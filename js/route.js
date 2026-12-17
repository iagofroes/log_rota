// Ordena as paradas pelo menor tempo de deslocamento (caminho aberto, saindo do ponto de partida).
// As paradas de um mesmo trecho (sacola) sempre saem juntas, uma atrás da outra.

export const MODES = {
  pe: { label: 'A pé', verb: 'andando', server: 'https://routing.openstreetmap.de/routed-foot', profile: 'foot', speed: 1.2, maps: 'walking' },
  moto: { label: 'Moto', verb: 'de moto', server: 'https://router.project-osrm.org', profile: 'driving', speed: 6, maps: 'two-wheeler' },
  carro: { label: 'Carro', verb: 'dirigindo', server: 'https://router.project-osrm.org', profile: 'driving', speed: 6, maps: 'driving' },
};

function haversine(a, b) {
  const rad = x => x * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

const coords = pts => pts.map(p => `${p.lon},${p.lat}`).join(';');

async function osrm(mode, service, pts, query = '') {
  const res = await fetch(`${mode.server}/${service}/v1/${mode.profile}/${coords(pts)}${query}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  return res.json();
}

async function matrix(mode, pts) {
  try {
    const { durations } = await osrm(mode, 'table', pts);
    return durations.map((row, i) => row.map((d, j) => d ?? haversine(pts[i], pts[j]) / mode.speed));
  } catch {
    return pts.map(a => pts.map(b => haversine(a, b) / mode.speed));
  }
}

// Vizinho mais próximo + melhorias locais (inverter trecho e mover parada).
// A matriz é assimétrica (mão única), por isso o custo é sempre recalculado inteiro.
export function solve(m) {
  const n = m.length;
  const cost = p => p.reduce((s, x, i) => i ? s + m[p[i - 1]][x] : 0, 0);
  const left = new Set(Array.from({ length: n - 1 }, (_, i) => i + 1));
  let path = [0];
  while (left.size) {
    const last = path[path.length - 1];
    let pick = null;
    for (const j of left) if (pick === null || m[last][j] < m[last][pick]) pick = j;
    path.push(pick);
    left.delete(pick);
  }
  let bestCost = cost(path), improved = true;
  const attempt = cand => {
    const c = cost(cand);
    if (c < bestCost - 1e-6) { path = cand; bestCost = c; improved = true; }
  };
  while (improved) {
    improved = false;
    for (let i = 1; i < n; i++) {
      for (let j = 1; j < n; j++) {
        if (i === j) continue;
        if (i < j) attempt([...path.slice(0, i), ...path.slice(i, j + 1).reverse(), ...path.slice(j + 1)]);
        const moved = path.slice();
        moved.splice(j, 0, ...moved.splice(i, 1));
        attempt(moved);
      }
    }
  }
  return path;
}

// Primeiro decide a ordem dos trechos, depois a ordem das paradas dentro de cada um.
function orderByUnit(m, units) {
  const members = new Map();
  units.forEach((u, i) => {
    if (!members.has(u)) members.set(u, []);
    members.get(u).push(i + 1); // índice na matriz; o 0 é o ponto de partida
  });
  const nodes = [[0], ...members.values()];
  const between = nodes.map(a => nodes.map(b => {
    let min = Infinity;
    for (const i of a) for (const j of b) min = Math.min(min, m[i][j]);
    return min;
  }));
  const order = [];
  let last = 0;
  for (const k of solve(between).slice(1)) {
    const idx = [last, ...nodes[k]];
    const inside = solve(idx.map(i => idx.map(j => m[i][j]))).slice(1).map(x => idx[x]);
    order.push(...inside);
    last = inside[inside.length - 1];
  }
  return order;
}

// Caminho até uma parada só. Sem o serviço de ruas, devolve a linha reta.
export async function routeTo(from, to, modeKey) {
  const mode = MODES[modeKey];
  try {
    const r = (await osrm(mode, 'route', [from, to], '?overview=full&geometries=geojson')).routes[0];
    return { line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]), m: r.distance, min: r.duration / 60 };
  } catch {
    const m = haversine(from, to);
    return { line: [[from.lat, from.lon], [to.lat, to.lon]], m, min: null };
  }
}

export async function bestRoute(start, stops, unitOf, modeKey) {
  const mode = MODES[modeKey];
  const order = orderByUnit(await matrix(mode, [start, ...stops]), stops.map(unitOf));
  const ordered = order.map(i => stops[i - 1]);
  try {
    const { routes } = await osrm(mode, 'route', [start, ...ordered], '?overview=full&geometries=geojson');
    const r = routes[0];
    // legs[i] é o deslocamento até a parada i.
    const unitMin = {};
    r.legs.forEach((leg, i) => {
      const u = unitOf(ordered[i]);
      unitMin[u] = (unitMin[u] ?? 0) + leg.duration / 60;
    });
    return {
      ordered, unitMin,
      line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      km: r.distance / 1000,
      min: r.duration / 60,
    };
  } catch {
    return { ordered, unitMin: {}, line: [start, ...ordered].map(p => [p.lat, p.lon]), km: null, min: null };
  }
}

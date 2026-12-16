// Endereço -> coordenadas. Tenta do mais preciso para o menos preciso.

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;

async function nominatim(params) {
  // Política do Nominatim público: no máximo 1 requisição por segundo.
  await sleep(Math.max(0, lastCall + 1100 - Date.now()));
  lastCall = Date.now();
  const qs = new URLSearchParams({ format: 'jsonv2', limit: '5', countrycodes: 'br', addressdetails: '1', ...params });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${qs}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Serviço de mapa indisponível (${res.status})`);
  return res.json();
}

const norm = s => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Ruas com o mesmo nome existem em bairros diferentes: escolhe pelo CEP, depois pelo bairro.
function best(results, a) {
  const cep5 = (a.cep ?? '').replace(/\D/g, '').slice(0, 5);
  const bairro = norm(a.bairro);
  const score = r => {
    let s = 0;
    if (cep5 && (r.address?.postcode ?? '').replace(/\D/g, '').startsWith(cep5)) s += 2;
    if (bairro && norm(r.display_name).includes(bairro)) s += 1;
    return s;
  };
  return results.slice().sort((x, y) => score(y) - score(x))[0];
}

async function cepCoords(cep) {
  try {
    const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${cep}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const c = (await res.json()).location?.coordinates;
    const lat = parseFloat(c?.latitude), lon = parseFloat(c?.longitude);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  } catch {
    return null;
  }
}

export async function geocode(a) {
  const city = a.cidade || 'Salvador';
  const state = a.uf || 'BA';

  if (a.rua) {
    const street = [a.numero, a.rua].filter(Boolean).join(' ');
    let found = best(await nominatim({ street, city, state }), a);
    if (!found) found = best(await nominatim({ q: [a.rua, a.bairro, city, state].filter(Boolean).join(', ') }), a);
    if (found) {
      return { lat: +found.lat, lon: +found.lon, precision: found.address?.house_number ? 'exata' : 'rua' };
    }
  }

  const cep = (a.cep ?? '').replace(/\D/g, '');
  if (cep.length === 8) {
    const c = await cepCoords(cep);
    if (c) return { ...c, precision: 'cep' };
  }

  if (a.bairro) {
    const found = (await nominatim({ q: [a.bairro, city, state].join(', ') }))[0];
    if (found) return { lat: +found.lat, lon: +found.lon, precision: 'bairro' };
  }
  return null;
}

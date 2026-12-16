// Divide os pacotes de uma rua em trechos (sacolas) que dá para levar a pé.
// Funções puras: recebem as paradas de UMA rua e gravam stop.trecho ('1', '2', '?', ou null se a rua não foi dividida).

const num = s => {
  const n = parseInt(s.addr.numero, 10);
  return Number.isFinite(n) ? n : null;
};
const size = stops => stops.reduce((n, s) => n + s.packages.length, 0);

// Beco, caminho ou viela citado no complemento é uma entrada à parte. Devolve ex.: "Caminho 5".
const NOMES = { cam: 'Caminho', caminho: 'Caminho', beco: 'Beco', bc: 'Beco', viela: 'Viela', travessa: 'Travessa', trav: 'Travessa', tv: 'Travessa' };
export function beco(stop) {
  const text = stop.packages.map(p => p.complemento).join(' ').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const m = text.match(/\b(caminho|cam|beco|bc|viela|travessa|trav|tv)\b\.?\s*(?:n[o.]?\s*)?(\d+|[a-z]\b)/i);
  return m ? `${NOMES[m[1].toLowerCase()]} ${m[2].replace(/^0+(?=\d)/, '').toUpperCase()}` : null;
}

// Corta uma lista já ordenada em pedaços com quantidades de pacotes parecidas, sem separar os pacotes de uma casa.
function chunk(stops, max) {
  const k = Math.ceil(size(stops) / max);
  const out = [];
  let cur = [], left = size(stops);
  for (const s of stops) {
    const target = Math.min(max, Math.ceil(left / Math.max(1, k - out.length)));
    if (cur.length && size(cur) + s.packages.length > target) {
      out.push(cur);
      left -= size(cur);
      cur = [];
    }
    cur.push(s);
  }
  if (cur.length) out.push(cur);
  return out;
}

export function divide(stops, max, sides) {
  for (const s of stops) s.trecho = null;
  const becos = new Map();
  const main = [], semNumero = [];
  for (const s of stops) {
    const b = beco(s);
    if (b) becos.set(b, [...(becos.get(b) ?? []), s]);
    else if (num(s) === null) semNumero.push(s);
    else main.push(s);
  }
  if (size(stops) <= max && !becos.size && !sides) return;

  main.sort((a, b) => num(a) - num(b));
  const lados = sides ? [main.filter(s => num(s) % 2), main.filter(s => !(num(s) % 2))] : [main];
  const parts = [
    ...lados.filter(l => l.length).flatMap(l => chunk(l, max)),
    ...[...becos.values()].flatMap(l => chunk(l.sort((a, b) => (num(a) ?? 0) - (num(b) ?? 0)), max)),
  ];
  // Rua que resultou num trecho só não precisa de subdivisão.
  if (parts.length + (semNumero.length ? 1 : 0) < 2) return;
  parts.forEach((part, i) => part.forEach(s => { s.trecho = String(i + 1); }));
  for (const s of semNumero) s.trecho = '?';
}

// Pacote que chega depois da divisão: entra num trecho que já existe, sem mexer nas sacolas prontas.
export function place(stop, siblings) {
  const divided = siblings.filter(s => s.trecho);
  if (!divided.length) return null;
  const b = beco(stop);
  const sameBeco = b && divided.find(s => beco(s) === b);
  if (sameBeco) return sameBeco.trecho;
  const n = num(stop);
  const numbered = divided.filter(s => s.trecho !== '?' && num(s) !== null && !beco(s));
  if (n === null || b || !numbered.length) return '?';
  numbered.sort((x, y) => Math.abs(num(x) - n) - Math.abs(num(y) - n));
  return numbered[0].trecho;
}

// Texto curto do que tem no trecho: "nº 2 ao 140", "Caminho 5", "sem número".
export function describe(stops) {
  const b = [...new Set(stops.map(beco))];
  if (b.length === 1 && b[0]) return b[0];
  const ns = stops.map(num).filter(n => n !== null);
  if (!ns.length) return 'sem número';
  const [lo, hi] = [Math.min(...ns), Math.max(...ns)];
  return lo === hi ? `nº ${lo}` : `nº ${lo} ao ${hi}`;
}

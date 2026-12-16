// Sincronização de uma tarefa compartilhada. Cada pacote vira um registro; só o que mudou neste
// aparelho desde a última sincronização é enviado, então quem estava sem sinal não desfaz o dos outros.
import { SERVIDOR } from './config.js';

const uid = () => Math.random().toString(36).slice(2, 10);

export function eu() {
  let id = localStorage.getItem('logrota.pessoa');
  if (!id) localStorage.setItem('logrota.pessoa', id = uid() + uid());
  return { id, nome: localStorage.getItem('logrota.nome') || '' };
}

const enderecoDe = a => ({
  rua: a.rua || '', numero: a.numero || '', bairro: a.bairro || '',
  cidade: a.cidade || '', uf: a.uf || '', cep: a.cep || '',
});

// Sempre com os mesmos campos na mesma ordem, para dar pra comparar como texto.
function normalizar(r) {
  return JSON.stringify({
    addr: enderecoDe(r.addr ?? {}), lat: r.lat ?? null, lon: r.lon ?? null, precision: r.precision || 'nao',
    duvida: !!r.duvida, trecho: r.trecho ?? null, com: r.com ? { id: r.com.id, nome: r.com.nome } : null,
    nome: r.nome || '', complemento: r.complemento || '', recebedor: r.recebedor || '',
    rastreio: r.rastreio || '', outros: r.outros ?? [], status: r.status || 'pendente',
    motivo: r.motivo || '', anterior: r.anterior || '', por: r.por || '',
  });
}

function registros(state) {
  const out = new Map();
  for (const s of state.stops) {
    if (s.precision === 'buscando') continue;
    for (const p of s.packages) out.set(p.id, normalizar({ ...p, addr: s.addr, lat: s.lat, lon: s.lon, precision: s.precision, duvida: s.duvida, trecho: s.trecho, com: s.com }));
  }
  return out;
}

function remover(state, id) {
  for (const s of state.stops) s.packages = s.packages.filter(p => p.id !== id);
  state.stops = state.stops.filter(s => s.packages.length);
}

function aplicar(state, id, texto) {
  const { addr, lat, lon, precision, duvida, trecho, com, ...campos } = JSON.parse(texto);
  const chave = JSON.stringify(addr);
  let parada = state.stops.find(s => s.packages.some(p => p.id === id));
  if (parada && JSON.stringify(enderecoDe(parada.addr)) !== chave) {
    remover(state, id);
    parada = null;
  }
  parada ??= state.stops.find(s => addr.rua && addr.numero && s.precision !== 'buscando' && JSON.stringify(enderecoDe(s.addr)) === chave);
  if (!parada) state.stops.push(parada = { id: uid(), packages: [] });
  Object.assign(parada, { addr, lat, lon, precision, duvida, trecho, com });
  const p = parada.packages.find(x => x.id === id);
  if (p) Object.assign(p, campos);
  else parada.packages.push({ id, ...campos });
}

async function chamar(caminho, corpo) {
  const res = await fetch(SERVIDOR + caminho, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Codigo': localStorage.getItem('logrota.codigo') || '' },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(20000),
  });
  const dados = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(dados?.erro ?? `servidor (${res.status})`), { status: res.status });
  return dados;
}

export const criarSala = nome => chamar('/v1/tarefas', { nome }).then(d => d.id);

// Uma rodada: envia o que mudou aqui e aplica o que mudou lá. Devolve true se a lista local mudou.
export async function sincronizar(sala, state) {
  state.sync ??= { rev: -1, base: {} };
  const antes = registros(state);
  const presentes = new Set(state.stops.flatMap(s => s.packages.map(p => p.id)));
  const mudancas = [];
  for (const [id, texto] of antes) if (state.sync.base[id] !== texto) mudancas.push({ id, dados: JSON.parse(texto) });
  for (const id of Object.keys(state.sync.base)) if (!presentes.has(id)) mudancas.push({ id, apagado: true });

  const r = await chamar(`/v1/tarefas/${sala}`, { rev: state.sync.rev, mudancas, ruas: state.groups });
  let mudou = false;
  if (JSON.stringify(r.ruas) !== JSON.stringify(state.groups)) {
    // As letras das sacolas são as do servidor, para serem as mesmas em todos os celulares.
    state.groups = r.ruas;
    mudou = true;
  }
  if (r.igual) return { mudou, nome: r.nome };

  const agora = registros(state);
  const base = {};
  for (const { id, dados, apagado } of r.pacotes) {
    // Mexido neste aparelho enquanto a resposta vinha: fica o daqui, e sobe na próxima rodada.
    const mexido = agora.get(id) !== antes.get(id);
    if (apagado) {
      if (agora.has(id)) { remover(state, id); mudou = true; }
      continue;
    }
    const remoto = normalizar(dados);
    base[id] = remoto;
    if (mexido || agora.get(id) === remoto) continue;
    aplicar(state, id, remoto);
    mudou = true;
  }
  state.sync = { rev: r.rev, base };
  return { mudou, nome: r.nome };
}

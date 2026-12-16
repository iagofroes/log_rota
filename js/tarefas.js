// Cada tarefa é uma lista independente: pacotes, sacolas, rota e resumo próprios.
// A primeira usa a chave antiga (logrota.v1), então o que já estava salvo continua lá.
const INDICE = 'logrota.tarefas';
const PRIMEIRA = { id: 'v1', nome: 'Minha rota' };

function ler() {
  try {
    const i = JSON.parse(localStorage.getItem(INDICE));
    if (i?.lista?.length) return i;
  } catch {}
  return { atual: PRIMEIRA.id, lista: [{ ...PRIMEIRA }] };
}

let indice = ler();
const gravar = () => localStorage.setItem(INDICE, JSON.stringify(indice));
if (!indice.lista.some(t => t.id === indice.atual)) indice.atual = indice.lista[0].id;

const chaveDe = id => id === 'v1' ? 'logrota.v1' : `logrota.t.${id}`;
const novoId = () => Math.random().toString(36).slice(2, 10);

export const atual = () => indice.lista.find(t => t.id === indice.atual);
export const lista = () => indice.lista;
export const STORE = chaveDe(indice.atual);

export function criar(nome, sala = null) {
  const t = { id: novoId(), nome, ...(sala && { sala }) };
  indice.lista.push(t);
  indice.atual = t.id;
  gravar();
  return t;
}

export function abrir(id) {
  indice.atual = id;
  gravar();
  location.reload();
}

export function mudar(campos) {
  Object.assign(atual(), campos);
  gravar();
}

export function apagar(id) {
  localStorage.removeItem(chaveDe(id));
  indice.lista = indice.lista.filter(t => t.id !== id);
  if (!indice.lista.length) indice.lista.push({ id: novoId(), nome: PRIMEIRA.nome });
  if (!indice.lista.some(t => t.id === indice.atual)) indice.atual = indice.lista[0].id;
  gravar();
}

export function andamento(id) {
  try {
    const pacotes = (JSON.parse(localStorage.getItem(chaveDe(id)))?.stops ?? []).flatMap(s => s.packages);
    return { total: pacotes.length, faltam: pacotes.filter(p => (p.status ?? 'pendente') === 'pendente').length };
  } catch {
    return { total: 0, faltam: 0 };
  }
}

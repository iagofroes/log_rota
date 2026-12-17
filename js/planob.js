// Plano B para quando a IA não está disponível: código de barras, OCR no aparelho,
// memória de CEPs já vistos e fila de fotos esperando leitura.

import { atual } from './tarefas.js';
import { SERVIDOR } from './config.js';

const plain = s => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const words = s => plain(s).replace(/[^a-z0-9]+/g, ' ').trim();

async function toCanvas(blob, scale, filter = 'none') {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(scale, 2600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  const ctx = c.getContext('2d');
  ctx.filter = filter;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

// ---------- código de barras / QR ----------

let detector;
function getDetector() {
  detector ??= import('https://cdn.jsdelivr.net/npm/barcode-detector@3.0.0/dist/es/ponyfill.js')
    .then(({ BarcodeDetector }) => new BarcodeDetector({ formats: ['code_128', 'qr_code'] }))
    .catch(e => { detector = null; throw e; });
  return detector;
}

// Códigos da J&T encontrados na foto. No QR do Mercado Livre o código vem dentro de um JSON.
export async function readBarcodes(blob) {
  try {
    const det = await getDetector();
    const found = new Set();
    for (const scale of [1, 2]) {
      for (const hit of await det.detect(await toCanvas(blob, scale))) {
        for (const c of hit.rawValue.match(/(?<!\d)(?:888|999)\d{12}(?!\d)/g) ?? []) found.add(c);
      }
      if (found.size) break;
    }
    return [...found];
  } catch {
    return [];
  }
}

// ---------- memória de CEPs ----------

const MEMORY = 'logrota.ceps.v2';
const loadMemory = () => {
  try { return JSON.parse(localStorage.getItem(MEMORY)) || {}; } catch { return {}; }
};

// confirmed: alguém conferiu na tela. O que foi conferido não é sobrescrito por leitura da IA.
export function learn(addr, confirmed) {
  const cep = (addr.cep || '').replace(/\D/g, '');
  if (cep.length !== 8 || !addr.rua) return;
  const mem = loadMemory();
  if (mem[cep]?.confirmed && !confirmed) return;
  mem[cep] = { rua: addr.rua, bairro: addr.bairro || '', cidade: addr.cidade || '', uf: addr.uf || '', confirmed };
  localStorage.setItem(MEMORY, JSON.stringify(mem));
  if (!confirmed) return;
  localStorage.setItem(OUTBOX, JSON.stringify({ ...outbox(), [cep]: mem[cep] }));
  syncCeps();
}

// O que foi conferido aqui sobe para o servidor, e o que os colegas conferiram desce.
const OUTBOX = 'logrota.ceps.v2.enviar';
const outbox = () => {
  try { return JSON.parse(localStorage.getItem(OUTBOX)) || {}; } catch { return {}; }
};
let syncingCeps = false;
export async function syncCeps() {
  const codigo = localStorage.getItem('logrota.codigo');
  if (!SERVIDOR || !codigo || !navigator.onLine || syncingCeps) return;
  syncingCeps = true;
  const sent = outbox();
  try {
    const res = await fetch(SERVIDOR + '/v2/ceps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codigo': codigo },
      body: JSON.stringify({ novos: Object.entries(sent).map(([cep, { rua, bairro, cidade, uf }]) => ({ cep, rua, bairro, cidade, uf })) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return;
    const { ceps } = await res.json();
    const waiting = outbox(), mem = loadMemory();
    // Só sai da fila o que foi enviado e não mudou enquanto a resposta vinha.
    for (const [cep, v] of Object.entries(sent)) if (JSON.stringify(waiting[cep]) === JSON.stringify(v)) delete waiting[cep];
    for (const { cep, ...addr } of ceps) if (!waiting[cep]) mem[cep] = { ...addr, confirmed: true };
    localStorage.setItem(MEMORY, JSON.stringify(mem));
    localStorage.setItem(OUTBOX, JSON.stringify(waiting));
  } catch {
    // Sem sinal ou servidor fora: tenta de novo na próxima vez.
  } finally {
    syncingCeps = false;
  }
}

const official = new Map();
async function correios(cep) {
  if (official.has(cep)) return official.get(cep);
  if (!navigator.onLine) return null;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(6000) });
    const d = res.ok ? await res.json() : null;
    const addr = d && !d.erro ? { rua: d.logradouro, bairro: d.bairro, cidade: d.localidade, uf: d.uf } : null;
    if (addr) official.set(cep, addr);
    return addr;
  } catch {
    return null;
  }
}

// Os Correios mandam. A memória entra sem internet, ou para CEP que não tem rua cadastrada.
export async function lookupCep(cep) {
  const addr = await correios(cep);
  if (addr?.rua) return addr;
  const known = loadMemory()[cep];
  if (!known) return addr;
  const { confirmed, ...saved } = known;
  return saved;
}

const semTipo = rua => words(rua).split(' ').filter(w => !/^(rua|r|avenida|av|estrada|estr|est|travessa|trav|tv|alameda|al|praca|pc|ladeira|lad|do|da|de|dos|das)$/.test(w)).join(' ');

// Confere a rua lida com a rua do CEP. Devolve a rua a usar e, se as duas não batem, o aviso.
export async function checkStreet(rua, cep) {
  if ((cep || '').length !== 8) return { rua };
  const certa = (await correios(cep))?.rua;
  if (!certa) return { rua };
  if (!rua) return { rua: certa };
  const [lida, oficial] = [semTipo(rua), semTipo(certa)];
  if (!lida || !oficial) return { rua };
  if (lida === oficial) return { rua: certa };
  const nums = s => (s.match(/\b\d+\b/g) ?? []).join();
  if (nums(lida) === nums(oficial) && (streetDistance(lida, oficial) !== Infinity || streetDistance(oficial, lida) !== Infinity)) return { rua: certa };
  return { rua, aviso: `a IA leu "${rua}", mas o CEP é de "${certa}". Confira o endereço` };
}

// ---------- OCR ----------

let worker;
function getWorker() {
  worker ??= (async () => {
    if (!window.Tesseract) {
      await new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
        s.onload = ok;
        s.onerror = () => { s.remove(); fail(new Error('sem conexão para baixar o leitor')); };
        document.head.append(s);
      });
    }
    return window.Tesseract.createWorker('por');
  })().catch(e => { worker = null; throw e; });
  return worker;
}

function findCep(text) {
  for (const line of text.split('\n')) {
    // Só vale CEP da Bahia escrito junto de "CEP" ou de "Salvador": a etiqueta também traz o CEP do remetente.
    if (!/cep|ador\b/.test(plain(line))) continue;
    const m = line.replace(/(\d)[\s.\-–]+(?=\d)/g, '$1').match(/(?<!\d)4[0-8]\d{6}(?!\d)/);
    if (m) return m[0];
  }
  return '';
}

function findNumber(text, rua) {
  const last = words(rua).split(' ').pop();
  if (!last) return '';
  const m = words(text).match(new RegExp(`\\b${last} (?:n )?(\\d{1,5})\\b`));
  return m ? m[1] : '';
}

// Trocas comuns do OCR entre número e letra.
const OCR = { 0: 'o', 1: 'l', i: 'l', 5: 's', 8: 'b' };
const loose = w => w.replace(/[01i58]/g, c => OCR[c]);

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}

// Quantas letras separam a rua do trecho mais parecido do texto. Infinity se não é ela.
// Palavra curta ou com número tem de bater exata: "Caminho 5" não é "Caminho 6", nem "Cajazeiras V" é "Cajazeiras X".
export function streetDistance(text, rua) {
  const target = words(rua).split(' ');
  const found = words(text).split(' ');
  const budget = Math.min(3, Math.floor(target.join('').length / 6));
  let best = Infinity;
  for (let i = 0; i + target.length <= found.length; i++) {
    let total = 0;
    for (let k = 0; k < target.length && total <= budget; k++) {
      const a = target[k], b = found[i + k];
      if (a === b) continue;
      if (a.length <= 3 || /^\d+$/.test(a)) { total = Infinity; break; }
      total += distance(loose(a), loose(b)) || .5;
    }
    if (total <= budget && total < best) best = total;
  }
  return best;
}

// Procura no texto uma rua que o app já conhece, aceitando pequenos erros de leitura.
export function findKnownStreet(text) {
  const scored = Object.entries(loadMemory()).map(e => [e, streetDistance(text, e[1].rua)]);
  const best = Math.min(...scored.map(x => x[1]));
  if (best === Infinity) return null;
  const hits = scored.filter(x => x[1] === best).map(x => x[0]);
  const ruas = new Set(hits.map(([, a]) => words(a.rua)));
  if (ruas.size > 1) return null;
  const { confirmed, ...addr } = hits[0][1];
  // Rua com mais de um CEP conhecido: não dá para saber qual é.
  return { ...addr, cep: hits.length === 1 ? hits[0][0] : '' };
}

export async function readWithoutAI(blob) {
  const w = await getWorker();
  let text = '', cep = '';
  for (const [scale, filter] of [[2, 'grayscale(1) contrast(1.4)'], [1.5, 'grayscale(1)']]) {
    const { data } = await w.recognize(await toCanvas(blob, scale, filter));
    text += '\n' + data.text;
    cep = findCep(text);
    if (cep) break;
  }
  let addr = null;
  if (cep) addr = { cep, ...(await lookupCep(cep)) };
  addr ??= findKnownStreet(text);
  if (!cep && !addr) return {};
  return { ...addr, numero: findNumber(text, addr.rua) };
}

// ---------- fila de fotos ----------
// Cada foto pertence à tarefa em que foi tirada. As de antes das tarefas existirem são da primeira.
const daTarefa = i => (i.tarefa ?? 'v1') === atual().id;

function db() {
  return new Promise((ok, fail) => {
    const req = indexedDB.open('logrota', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('fotos', { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}

async function tx(mode, fn) {
  const conn = await db();
  try {
    return await new Promise((ok, fail) => {
      const t = conn.transaction('fotos', mode);
      const req = fn(t.objectStore('fotos'));
      t.oncomplete = () => ok(req.result);
      t.onerror = () => fail(t.error);
    });
  } finally {
    conn.close();
  }
}

export const queue = {
  list: async () => (await tx('readonly', s => s.getAll())).filter(daTarefa),
  add: (blob, error, auto) => tx('readwrite', s => s.add({ blob, error, auto, tarefa: atual().id })),
  update: item => tx('readwrite', s => s.put(item)),
  remove: id => tx('readwrite', s => s.delete(id)),
  clear: async () => { for (const i of await queue.list()) await queue.remove(i.id); },
};

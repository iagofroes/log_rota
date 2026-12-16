// Plano B para quando a IA não está disponível: código de barras, OCR no aparelho,
// memória de CEPs já vistos e fila de fotos esperando leitura.

import { atual } from './tarefas.js';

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

const MEMORY = 'logrota.ceps';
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
}

export async function lookupCep(cep) {
  const known = loadMemory()[cep];
  if (known) {
    const { confirmed, ...addr } = known;
    return addr;
  }
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(8000) });
    const d = res.ok ? await res.json() : null;
    return d && !d.erro ? { rua: d.logradouro, bairro: d.bairro, cidade: d.localidade, uf: d.uf } : null;
  } catch {
    return null;
  }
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

// Procura no texto uma rua que o app já conhece.
function findKnownStreet(text) {
  const t = ` ${words(text)} `;
  const hits = Object.entries(loadMemory()).filter(([, a]) => t.includes(` ${words(a.rua)} `));
  if (!hits.length) return null;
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

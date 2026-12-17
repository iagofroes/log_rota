import { readLabel } from './extract.js';
import { geocode } from './geo.js';
import { bestRoute, routeTo, MODES } from './route.js';
import { SERVIDOR } from './config.js';
import { confirmar, perguntar } from './aviso.js';
import * as tarefas from './tarefas.js';
import { eu, criarSala, sincronizar } from './equipe.js';
import { divide, place, describe } from './trechos.js';
import { queue, learn, syncCeps, checkStreet, lookupCep, readBarcodes, readWithoutAI } from './planob.js';

const $ = sel => document.querySelector(sel);
const STORE = tarefas.STORE;
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// stops: [{ id, addr, lat, lon, precision, duvida, packages: [{ id, nome, complemento, rastreio, status, motivo }] }]
//   status do pacote: 'pendente' | 'entregue' | 'nao'
// groups: { [chave da rua]: letra }. A letra não muda depois de dada, porque os pacotes já foram separados por ela.
// closed: a leitura terminou e as ruas longas foram divididas em trechos (stop.trecho). sides: ruas feitas um lado por vez.
let state = { stops: [], start: null, groups: {}, closed: false, max: 20, mode: 'pe', sides: {}, unitMin: {} };
try { state = { ...state, ...JSON.parse(localStorage.getItem(STORE) || '{}') }; } catch {}
let syncSoon = () => {};
const persist = () => localStorage.setItem(STORE, JSON.stringify(state));
const save = () => { persist(); syncSoon(); };
const config = () => {
  const model = localStorage.getItem('logrota.model');
  return {
    key: localStorage.getItem('logrota.key') || '',
    codigo: localStorage.getItem('logrota.codigo') || '',
    // 'gemini-flash-latest' era o padrão antigo, gravado ao salvar a Config.
    model: !model || model === 'gemini-flash-latest' ? DEFAULT_MODEL : model,
  };
};

const hasAccess = () => SERVIDOR ? !!config().codigo : !!config().key;

// Links de convite: o código de acesso ou a tarefa chegam depois do # e saem da barra de endereço na hora.
function takeInvite() {
  const room = location.hash.match(/^#tarefa=([a-f0-9]{32})$/);
  if (room) {
    history.replaceState(null, '', location.pathname + location.search);
    const known = tarefas.lista().find(t => t.sala === room[1]);
    if (known) tarefas.abrir(known.id);
    else { tarefas.criar('Tarefa compartilhada', room[1]); location.reload(); }
    return false;
  }
  const invite = location.hash.match(/^#codigo=([a-f0-9]{36})$/);
  if (!invite) return false;
  localStorage.setItem('logrota.codigo', invite[1]);
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
takeInvite();
window.addEventListener('hashchange', () => takeInvite() && renderAlerts());

const uid = () => Math.random().toString(36).slice(2, 10);
const plain = s => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const norm = s => plain(s).replace(/[^a-z0-9]/g, '');
// Identifica a casa. "02" e "2" são a mesma; sem nenhum dígito (S/N) não dá pra saber, e nunca junta.
const addrKey = a => a.rua && /\d/.test(a.numero || '') ? [a.rua, norm(a.numero).replace(/^0+(?=\d)/, ''), (a.cep || a.bairro)].map(norm).join('|') : null;
const addrOf = d => ({
  rua: d.rua || '', numero: d.numero || '', bairro: d.bairro || '',
  cidade: d.cidade || '', uf: d.uf || '', cep: (d.cep || '').replace(/\D/g, ''),
});
const cleanCode = c => String(c ?? '').replace(/[^a-zA-Z0-9]/g, '');
const isJT = c => /^(888|999)\d{12}$/.test(c);

// A etiqueta pode ter vários códigos de barras (o Mercado Livre tem o "Envio" e o da J&T). Vale o da J&T.
function codesOf(d) {
  const main = cleanCode(d.rastreio);
  if (!d.codigos) return { rastreio: main, outros: d.outros ?? [] };
  const all = [...new Set([main, ...d.codigos.map(cleanCode)])].filter(c => c && c.length < 30);
  const rastreio = all.find(isJT) ?? (all.includes(main) ? main : all[0] ?? '');
  return { rastreio, outros: all.filter(c => c !== rastreio) };
}

// Tira o código interno do nome e separa do complemento quem está autorizado a receber.
function tidy(p) {
  p.nome = (p.nome || '').replace(/\s*\([^)]*\d[^)]*\)/g, '').trim();
  p.complemento ||= '';
  p.recebedor ||= '';
  const m = p.complemento.match(/(?:refer[eê]ncia:?\s*)?(?:na minha aus[eê]ncia,?\s*)?autorizo\s+a?\s*entrega.*?\bpara\s+(.+)$/i);
  if (m) {
    p.recebedor ||= m[1].trim();
    p.complemento = p.complemento.slice(0, m.index).replace(/[\s,.;-]+$/, '');
  }
  return p;
}

const pkgOf = d => tidy({
  id: uid(), nome: d.nome, complemento: d.complemento, recebedor: d.recebedor, ...codesOf(d),
  status: d.status || 'pendente', motivo: d.motivo || '',
});

// Foto de um pacote que já está na lista, mas com o código errado: corrige em vez de duplicar.
function fixExisting(d) {
  const read = pkgOf(d);
  if (!isJT(read.rastreio)) return null;
  for (const s of state.stops) {
    const p = s.packages.find(o => o.rastreio && !isJT(o.rastreio) && read.outros.includes(o.rastreio));
    if (p) {
      Object.assign(p, { rastreio: read.rastreio, outros: read.outros, nome: read.nome || p.nome, complemento: read.complemento, recebedor: read.recebedor });
      save();
      render();
      return s;
    }
  }
  return null;
}

const isPending = s => s.packages.some(p => p.status === 'pendente');
// Numa tarefa compartilhada, só entra na minha rota a sacola que eu peguei.
const isMine = s => !tarefas.atual().sala || s.com?.id === eu().id;
const withOther = s => !!tarefas.atual().sala && !!s.com && s.com.id !== eu().id;
const toDeliver = s => isPending(s) && isMine(s);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// ---------- grupos por rua ----------

const ABREV = { r: 'rua', av: 'avenida', estr: 'estrada', est: 'estrada', tv: 'travessa', trav: 'travessa', al: 'alameda', pc: 'praca', lad: 'ladeira' };
function streetKey(a) {
  if (!a.rua) return null;
  const words = plain(a.rua).split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length > 1 && ABREV[words[0]]) words[0] = ABREV[words[0]];
  return words.join('') + '|' + norm(a.bairro);
}

function letterFor(i) {
  return (i >= 26 ? letterFor(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
}

function groupOf(stop) {
  const key = streetKey(stop.addr);
  if (!key) return '?';
  state.groups[key] ??= letterFor(Object.keys(state.groups).length);
  return state.groups[key];
}

// Nome da sacola: a letra da rua, mais o número do trecho se a rua foi dividida. Ex.: "B" ou "B2".
const unitOf = s => groupOf(s) + (s.trecho ?? '');
const byUnit = (a, b) => unitOf(a).replace('?', '999').localeCompare(unitOf(b).replace('?', '999'), 'pt', { numeric: true });
const byNumber = (a, b) => (parseInt(a.addr.numero) || 0) - (parseInt(b.addr.numero) || 0);

function divideGroup(g) {
  divide(state.stops.filter(s => groupOf(s) === g && isPending(s)), state.max, state.sides[g]);
}

function signal(stop) {
  const read = stop.packages[stop.packages.length - 1];
  const g = unitOf(stop);
  const count = state.stops.filter(s => unitOf(s) === g).reduce((n, s) => n + s.packages.length, 0);
  const box = $('#signal');
  box.hidden = false;
  box.className = `signal ${groupOf(stop) === '?' ? 'bad' : stop.duvida ? 'warn' : ''}`;
  box.replaceChildren(
    el('div', { className: 'letter', textContent: g }),
    el('div', {},
      el('small', { textContent: 'Pacote lido: ' + title(stop.addr) }),
      el('strong', { textContent: g === '?' ? 'Separe para conferir o endereço' : `Coloque no grupo ${g}` }),
      codeTag(read),
      el('small', { textContent: `${plural(count, 'pacote', 'pacotes')} nesse grupo` }),
      stop.duvida && el('small', { className: 'alert', textContent: 'Etiqueta difícil de ler, confira o endereço' }),
    ),
  );
}

// ---------- estado ----------

function status(msg, level = 'warn') {
  $('#status').hidden = !msg;
  $('#status').className = `status ${level}`;
  $('#status').textContent = msg || '';
}

// Alertas permanentes: aparecem enquanto a situação durar.
const severity = s => s.duvida || ['bairro', 'nao'].includes(s.precision) ? 'bad' : ['exata', 'manual'].includes(s.precision) ? 'ok' : 'warn';
function renderAlerts() {
  const list = [];
  if (!navigator.onLine) list.push(['bad', 'Sem internet. As fotos ficam guardadas e são lidas quando o sinal voltar.']);
  if (!hasAccess()) list.push(['bad', SERVIDOR ? 'Falta o seu código de acesso. Abra o app pelo link que te mandaram ou cole o código em Config.' : 'Falta a chave da IA. Cole em Config para o app ler as fotos.']);
  const bad = state.stops.filter(s => isPending(s) && s.precision !== 'buscando' && severity(s) === 'bad').length;
  if (bad) list.push(['bad', `${plural(bad, 'endereço precisa', 'endereços precisam')} de conferência. Procure o que está em vermelho.`]);
  const noCode = state.stops.flatMap(s => s.packages).filter(p => p.status === 'pendente' && !p.rastreio).length;
  if (noCode) list.push(['warn', `${plural(noCode, 'pacote está', 'pacotes estão')} sem o código. Dá pra preencher em Editar.`]);
  // Na entrega a tela é do pacote atual: só o aviso de internet continua.
  const delivering = state.routed && !$('#tab-entregar').hidden;
  const shown = delivering ? list.filter(([, t]) => t.startsWith('Sem internet')) : list;
  $('#alerts').replaceChildren(...shown.map(([level, text]) => el('p', { className: `alert-box ${level}`, textContent: text })));
}

// Geocodificações em série, para respeitar o limite do serviço de mapa.
let geoQueue = Promise.resolve();
function locate(stop) {
  stop.precision = 'buscando';
  render();
  geoQueue = geoQueue.then(async () => {
    try {
      const r = await geocode(stop.addr);
      Object.assign(stop, r ?? { lat: null, lon: null, precision: 'nao' });
    } catch {
      Object.assign(stop, { lat: null, lon: null, precision: 'nao' });
    }
    clearRoute();
    save();
    render();
    fit();
  });
}

// Devolve a parada onde o pacote entrou, ou null se o rastreio já estava na lista.
function addPackage(data, duvida) {
  const pkg = pkgOf(data);
  if (pkg.rastreio && state.stops.some(s => s.packages.some(p => p.rastreio === pkg.rastreio))) return null;
  const addr = addrOf(data);
  const key = addrKey(addr);
  const same = key && state.stops.find(s => isPending(s) && addrKey(s.addr) === key);
  if (same) {
    same.packages.push(pkg);
    same.duvida ||= duvida;
    // Uma etiqueta completa a outra: o que faltou na primeira leitura vem da segunda.
    for (const k of ['bairro', 'cidade', 'uf', 'cep']) same.addr[k] ||= addr[k];
    groupOf(same);
    save();
    render();
    return same;
  }
  const stop = { id: uid(), addr, packages: [pkg], duvida, trecho: null };
  const g = groupOf(stop);
  if (state.closed) stop.trecho = place(stop, state.stops.filter(s => groupOf(s) === g));
  state.stops.push(stop);
  clearRoute();
  save();
  locate(stop);
  return stop;
}

let toastTimer;
function showUndo(message, undo) {
  const toast = $('#toast');
  toast.hidden = false;
  toast.querySelector('span').textContent = message;
  toast.querySelector('button').onclick = () => {
    undo();
    hideToast();
    save();
    render();
  };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}
function offerUndo(pkgs, message) {
  const before = pkgs.map(p => [p.id, p.status, p.motivo, p.por]);
  return () => showUndo(message, () => {
    // Procura pelo id: a sincronização pode ter trocado o objeto do pacote nesse meio tempo.
    const all = state.stops.flatMap(s => s.packages);
    for (const [id, st, motivo, por] of before) {
      const p = all.find(o => o.id === id);
      if (p) Object.assign(p, { status: st, motivo, por });
    }
  });
}
function hideToast() {
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
}

function deliver(pkgs) {
  const show = offerUndo(pkgs, pkgs.length > 1 ? `${pkgs.length} pacotes entregues` : 'Entregue');
  setPackages(pkgs, 'entregue');
  show();
  // Os botões da casa seguinte nascem no mesmo lugar: sem a pausa, um toque duplo marcaria ela também.
  const buttons = [...document.querySelectorAll('#current .ok, #current .no')];
  for (const b of buttons) b.disabled = true;
  setTimeout(() => buttons.forEach(b => { b.disabled = false; }), 700);
}

function setPackages(pkgs, newStatus, motivo = '') {
  const por = tarefas.atual().sala && newStatus !== 'pendente' ? eu().nome : '';
  for (const p of pkgs) Object.assign(p, { status: newStatus, motivo, por });
  status('');
  save();
  render();
}

function askReason() {
  const dlg = $('#dlg-motivo');
  $('#motivo-outro').value = '';
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => {
    const v = dlg.returnValue;
    if (!v || v === 'cancel') return resolve(null);
    const typed = $('#motivo-outro').value.trim();
    resolve(v === 'outro' ? typed || 'Outro motivo' : v);
  }, { once: true }));
}

async function notDelivered(pkgs) {
  const motivo = await askReason();
  if (!motivo) return;
  const show = offerUndo(pkgs, `Não entregue: ${motivo}`);
  setPackages(pkgs, 'nao', motivo);
  show();
}

// Lê uma foto com a IA e põe o pacote na lista. Devolve um aviso para a pessoa, ou ''.
// Lança erro se a IA não respondeu ou não achou endereço: aí a foto vai para a fila.
async function readPhoto(blob) {
  if (!hasAccess()) throw Object.assign(new Error(SERVIDOR ? 'falta o código de acesso em Config' : 'falta a chave do Gemini em Config'), { noKey: true });
  // O leitor de código de barras é baixado no primeiro uso: com sinal ruim, a leitura não espera por ele.
  const barcodes = Promise.race([readBarcodes(blob), new Promise(ok => setTimeout(ok, 6000, []))]);
  const [d, bars] = await Promise.all([readLabel(blob, config()), barcodes]);
  if (!d.rua && !d.cep) throw Object.assign(new Error('a IA não achou o endereço nessa foto'), { noAddress: true });
  // O código de barras é mais confiável que o número lido pela IA. Com mais de um na foto, só desempata.
  if (bars.length) {
    const code = bars.length === 1 ? bars[0] : bars.find(c => c === cleanCode(d.rastreio));
    if (code) Object.assign(d, { rastreio: code, codigos: [code, d.rastreio, ...(d.codigos ?? [])] });
  }
  const conferido = await checkStreet(d.rua, addrOf(d).cep);
  d.rua = conferido.rua;
  if (conferido.aviso) d.duvida = true;
  else if (addrOf(d).cep.length === 8 && !(d.bairro && d.cidade && d.uf)) {
    const lugar = await lookupCep(addrOf(d).cep);
    for (const k of ['bairro', 'cidade', 'uf']) d[k] ||= lugar?.[k] || '';
  }
  if (!d.duvida) learn(addrOf(d), false);
  const fixed = fixExisting(d);
  if (fixed) {
    signal(fixed);
    return 'esse pacote já estava na lista, corrigi o código dele';
  }
  const stop = addPackage({ ...d, status: 'pendente', motivo: '' }, !!d.duvida);
  if (!stop) return 'esse pacote já estava na lista';
  signal(stop);
  return conferido.aviso || '';
}

// Falhas passageiras (sem sinal, limite, servidor fora) são tentadas de novo sozinhas.
const isTemporary = e => !e.noKey && !e.noAddress && (e.status == null || e.status === 429 || e.status >= 500);
const reason = e => e instanceof TypeError ? 'sem internet' : e.name === 'TimeoutError' ? 'a IA demorou demais' : e.message;

async function handleFiles(input) {
  const files = [...input.files];
  input.value = '';
  if (!files.length) return;
  const problems = [];
  let kept = 0;
  for (const [i, file] of files.entries()) {
    status(`Lendo etiqueta ${i + 1} de ${files.length}...`);
    try {
      const note = await readPhoto(file);
      if (note) problems.push(`foto ${i + 1}: ${note}`);
    } catch (e) {
      await queue.add(file, reason(e), isTemporary(e));
      kept++;
      renderQueue();
    }
  }
  if (kept) problems.push(`${plural(kept, 'foto ficou guardada', 'fotos ficaram guardadas')} logo abaixo, nada se perdeu`);
  status(problems.join(' · '));
}

// ---------- importar print ----------

// Um print da lista de entregas traz vários pacotes. Nada entra antes de a pessoa conferir.
async function handlePrints(files) {
  if (!files.length) return;
  showTab('organizar');
  if (!hasAccess()) return status(SERVIDOR ? 'Pra ler o print falta o seu código de acesso.' : 'Pra ler o print falta a chave da IA em Config.', 'bad');
  const found = [], problems = [];
  for (const [i, file] of files.entries()) {
    status(files.length > 1 ? `Lendo print ${i + 1} de ${files.length}...` : 'Lendo o print...');
    try {
      const r = await readLabel(file, config(), 'lista');
      if (!Array.isArray(r.pacotes)) throw new Error('o servidor ainda não sabe ler print, precisa ser atualizado');
      found.push(...r.pacotes);
    } catch (e) {
      problems.push(`print ${i + 1}: ${reason(e)}`);
    }
  }
  // Prints tirados rolando a tela se sobrepõem: o mesmo pacote aparece em dois.
  const seen = new Set();
  const items = found.filter(d => {
    const code = codesOf(d).rastreio;
    const key = code || [d.rua, d.numero, d.nome].map(norm).join('|');
    return !seen.has(key) && seen.add(key);
  });
  status(problems.join(' · '), problems.length ? 'bad' : 'warn');
  if (!items.length) return problems.length || status('Não achei nenhum pacote nesse print.');
  const chosen = await reviewPrint(items);
  if (!chosen) return status('');
  let added = 0, repeated = 0;
  for (const d of chosen) {
    if (fixExisting(d)) { repeated++; continue; }
    if (addPackage({ ...d, status: 'pendente', motivo: '' }, !!d.duvida)) added++;
    else repeated++;
  }
  $('#signal').hidden = true;
  status([
    added ? `${plural(added, 'pacote adicionado', 'pacotes adicionados')}.` : 'Nenhum pacote novo.',
    repeated && `${plural(repeated, 'já estava', 'já estavam')} na lista.`,
    ...problems,
  ].filter(Boolean).join(' '), problems.length ? 'warn' : 'ok');
}

function reviewPrint(items) {
  const dlg = $('#dlg-print');
  const usable = d => !!(d.rua || d.cep);
  const rows = items.map(d => {
    const check = el('input', { type: 'checkbox', checked: usable(d), disabled: !usable(d) });
    const note = !usable(d) ? 'sem endereço no print, não dá pra adicionar' : d.duvida ? 'cortado ou duvidoso, confira' : '';
    return el('label', { className: `result pick ${!usable(d) ? 'off' : d.duvida ? 'doubt' : ''}` }, check,
      el('div', {},
        el('b', { textContent: usable(d) ? title(addrOf(d)) : '(sem endereço)' }),
        (d.bairro || d.cep) && el('small', { textContent: [d.bairro, d.cep].filter(Boolean).join(' · ') }),
        pkgInfo(pkgOf(d)),
        note && el('small', { className: 'warn-text', textContent: note }),
      ));
  });
  $('#print-list').replaceChildren(...rows);
  dlg.querySelector('h2').textContent = `Achei ${plural(items.length, 'pacote', 'pacotes')}`;
  const ok = dlg.querySelector('button[value=ok]');
  const chosen = () => items.filter((d, i) => rows[i].querySelector('input').checked);
  const update = () => {
    const n = chosen().length;
    ok.disabled = !n;
    ok.textContent = n ? `Adicionar ${n}` : 'Nada marcado';
  };
  $('#print-list').onchange = update;
  update();
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? chosen() : null), { once: true }));
}

// Prints que chegaram pelo menu Compartilhar do Android: o sw.js deixa eles guardados e abre o app.
async function takeShared() {
  if (!new URLSearchParams(location.search).has('prints') || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname);
  const cache = await caches.open('rotaxe-prints');
  const files = [];
  for (const req of await cache.keys()) {
    files.push(await (await cache.match(req)).blob());
    await cache.delete(req);
  }
  handlePrints(files);
}

// ---------- fotos aguardando ----------

let working = false;
let thumbs = [];

async function retryPhoto(item) {
  try {
    const note = await readPhoto(item.blob);
    await queue.remove(item.id);
    status(note);
    return true;
  } catch (e) {
    await queue.update({ ...item, error: reason(e), auto: isTemporary(e) });
    return false;
  }
}

async function retryQueue(onlyAuto) {
  if (working || !navigator.onLine) return;
  working = true;
  renderQueue();
  try {
    for (const item of await queue.list()) {
      if (onlyAuto && !item.auto) continue;
      // Se a IA continua fora, não adianta insistir com as outras agora.
      if (!(await retryPhoto(item)) && onlyAuto) break;
    }
  } finally {
    working = false;
    renderQueue();
  }
}

async function readOffline(item) {
  if (working) return;
  working = true;
  renderQueue();
  status('Lendo a etiqueta no celular, sem IA. Leva alguns segundos...');
  let found = {}, bars = [], note = '';
  try {
    [found, bars] = await Promise.all([
      readWithoutAI(item.blob).catch(() => { note = 'Não consegui abrir o leitor de texto (precisa de internet na primeira vez). '; return {}; }),
      readBarcodes(item.blob),
    ]);
  } finally {
    working = false;
    renderQueue();
  }
  status('');
  note += found.rua || found.cep
    ? 'Confira o endereço com a foto antes de salvar. Essa leitura não é da IA e pode errar.'
    : 'Não consegui ler o endereço. Digite o CEP olhando a foto: rua e bairro se preenchem.';
  const d = await editDialog({ cidade: 'Salvador', uf: 'BA', ...found, rastreio: bars.length === 1 ? bars[0] : '' }, { photo: item.blob, note });
  if (!d) return;
  if (!d.rua && !d.cep) return status('Faltou a rua ou o CEP. A foto continua guardada.');
  learn(addrOf(d), true);
  const stop = addPackage(d, false);
  if (stop) signal(stop);
  else status('Esse pacote já estava na lista.');
  await queue.remove(item.id);
  renderQueue();
}

async function renderQueue() {
  const items = await queue.list().catch(() => []);
  const box = $('#waiting');
  thumbs.forEach(URL.revokeObjectURL);
  thumbs = [];
  box.hidden = !items.length;
  box.replaceChildren();
  if (!items.length) return;
  box.append(
    el('h2', { textContent: plural(items.length, 'foto aguardando leitura', 'fotos aguardando leitura') }),
    el('p', { textContent: working ? 'Lendo...' : 'Quando a IA voltar, o app lê sozinho. Se tiver pressa, leia sem IA.' }),
  );
  for (const item of items) {
    const src = URL.createObjectURL(item.blob);
    thumbs.push(src);
    box.append(el('div', { className: 'wait' },
      el('img', { src, alt: 'Etiqueta aguardando leitura' }),
      el('div', {},
        el('small', { textContent: item.error }),
        el('button', { className: 'primary', textContent: 'Ler sem IA', disabled: working, onclick: () => readOffline(item) }),
        el('div', { className: 'row' },
          el('button', { textContent: 'Tentar com IA', disabled: working, onclick: async () => {
            working = true;
            renderQueue();
            status('Tentando com a IA...');
            try { if (!(await retryPhoto(item))) status('A IA ainda não conseguiu. A foto continua guardada.'); }
            finally { working = false; renderQueue(); }
          } }),
          el('button', { textContent: 'Descartar', disabled: working, onclick: async () => {
            if (!await confirmar('Descartar essa foto? O pacote não vai entrar na lista.', 'Descartar')) return;
            await queue.remove(item.id);
            renderQueue();
          } }),
        ),
      ),
    ));
  }
}

// ---------- edição ----------

function editDialog(values, { photo, note } = {}) {
  const dlg = $('#dlg-edit');
  const form = dlg.querySelector('form');
  form.reset();
  const img = $('#edit-photo');
  img.hidden = !photo;
  if (photo) {
    img.src = URL.createObjectURL(photo);
    dlg.addEventListener('close', () => URL.revokeObjectURL(img.src), { once: true });
  }
  $('#edit-note').hidden = !note;
  $('#edit-note').textContent = note || '';
  for (const [k, v] of Object.entries(values)) if (form.elements[k]) form.elements[k].value = v ?? '';
  editBefore = editValues();
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => {
    resolve(dlg.returnValue === 'ok' ? Object.fromEntries(new FormData(form)) : null);
  }, { once: true }));
}

async function editPackage(stop, pkg) {
  const d = await editDialog({ ...stop.addr, ...pkg });
  if (!d) return;
  d.rastreio = d.rastreio.replace(/\s/g, '');
  if (d.rastreio && state.stops.some(s => s.packages.some(o => o !== pkg && o.rastreio === d.rastreio))) {
    return status('Já existe outro pacote com esse código. Nada foi alterado.', 'bad');
  }
  $('#signal').hidden = true;
  // Só é uma correção de endereço se a pessoa mexeu na rua ou no CEP. Corrigir o nome não confere a rua.
  if (d.rua !== stop.addr.rua || addrOf(d).cep !== stop.addr.cep) learn(addrOf(d), true);
  if (JSON.stringify(addrOf(d)) === JSON.stringify(stop.addr)) {
    // Endereço igual: não refaz a busca, para não perder um pino já ajustado.
    Object.assign(pkg, tidy({ nome: d.nome, complemento: d.complemento, recebedor: d.recebedor, rastreio: d.rastreio }));
    stop.duvida = false;
    save();
    render();
    return;
  }
  // Tira o pacote da parada antiga e adiciona de novo, assim ele reagrupa se precisar.
  stop.packages = stop.packages.filter(p => p.id !== pkg.id);
  if (!stop.packages.length) state.stops = state.stops.filter(s => s !== stop);
  const moved = addPackage({ ...pkg, ...d }, false);
  if (moved) signal(moved);
  clearRoute();
}

async function removePackage(stop, pkg) {
  if (!await confirmar('Remover esse pacote da lista?', 'Remover')) return;
  // A sincronização pode ter trocado a parada enquanto a pergunta estava aberta.
  stop = state.stops.find(s => s.packages.some(p => p.id === pkg.id));
  if (!stop) return;
  stop.packages = stop.packages.filter(p => p.id !== pkg.id);
  if (!stop.packages.length) state.stops = state.stops.filter(s => s !== stop);
  $('#signal').hidden = true;
  clearRoute();
  save();
  render();
}

// ---------- mapa ----------

const map = L.map('map').setView([-12.905, -38.42], 12);
const esri = (layer, props = {}) => L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${layer}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, ...props });
const bases = {
  Ruas: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }),
  // Foto de cima, com os nomes das ruas por cima dela.
  'Satélite': L.layerGroup([
    esri('World_Imagery', { attribution: '&copy; Esri, Maxar, Earthstar Geographics' }),
    esri('Reference/World_Transportation'),
    esri('Reference/World_Boundaries_and_Places'),
  ]),
};
let base = localStorage.getItem('logrota.mapa') === 'Satélite' ? 'Satélite' : 'Ruas';
bases[base].addTo(map);
const baseBtn = L.DomUtil.create('button', 'map-btn base');
baseBtn.type = 'button';
const renderBase = () => {
  baseBtn.textContent = base === 'Ruas' ? 'Satélite' : 'Ruas';
  $('#map').classList.toggle('satelite', base !== 'Ruas');
};
L.DomEvent.disableClickPropagation(baseBtn);
baseBtn.onclick = () => {
  bases[base].remove();
  base = base === 'Ruas' ? 'Satélite' : 'Ruas';
  bases[base].addTo(map);
  localStorage.setItem('logrota.mapa', base);
  renderBase();
};
const baseControl = L.control({ position: 'topright' });
baseControl.onAdd = () => baseBtn;
baseControl.addTo(map);
renderBase();
const layer = L.layerGroup().addTo(map);
let line = null;
let picking = false;
let panelOpen = false;

function clearRoute() {
  state.unitMin = {};
  state.line = null;
  state.summary = '';
  drawRoute();
}

// O traçado fica salvo: a página pode ser recarregada quando a pessoa vai ao Maps e volta.
function drawRoute() {
  line?.remove();
  line = state.line ? L.polyline(state.line, { color: '#111', weight: 4, opacity: .75 }).addTo(map) : null;
  $('#summary').hidden = !state.summary;
  $('#summary').textContent = state.summary || '';
}

// manual: a pessoa escolheu o ponto no mapa, e o "Gerar melhor rota" não troca ele pelo GPS.
function setStart(lat, lon, manual = false) {
  state.start = { lat, lon, ...(manual && { manual }) };
  clearRoute();
  save();
  render();
}

const movedPins = () => state.stops.filter(s => toDeliver(s) && s.precision === 'manual');

async function resetMap() {
  if (!await confirmar('Voltar os pontos que você moveu pro lugar original e apagar o ponto de partida e a rota?\n\nOs pacotes e o que já foi entregue não mudam.', 'Resetar')) return;
  hideToast();
  following = false;
  state.start = null;
  state.routed = false;
  panelOpen = false;
  clearRoute();
  for (const s of movedPins()) {
    if (s.orig) {
      Object.assign(s, s.orig);
      delete s.orig;
    } else if (navigator.onLine) locate(s);
  }
  status('Mapa resetado.', 'ok');
  save();
  render();
  map.invalidateSize();
  fit();
}

// Rota até uma parada só, pedida no balão do pino. Não é salva nem mexe na ordem da rota do dia.
let solo = null;
function clearSolo() {
  solo?.line.remove();
  solo = null;
  renderSolo();
}
function renderSolo(msg = '') {
  const bar = $('#solo');
  bar.hidden = !solo && !msg;
  bar.querySelector('span').textContent = msg || solo?.text || '';
}
async function whereAmI() {
  // Com o ponto azul ligado, a posição vem dele: pedir outra ao GPS pode ficar esperando até estourar o tempo.
  for (let i = 0; watchId != null && !fresh && !gpsDenied && i < 40; i++) await new Promise(ok => setTimeout(ok, 250));
  if (watchId != null) {
    if (!fresh) return state.start;
    const { lat, lng } = me.dot.getLatLng();
    return { lat, lon: lng };
  }
  return new Promise(ok => {
    if (!navigator.geolocation || !isSecureContext) return ok(state.start);
    navigator.geolocation.getCurrentPosition(
      p => ok({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => ok(state.start),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });
}
let soloAsk = 0, soloId = null;
async function routeToStop(s, follow = false) {
  const ask = ++soloAsk;
  map.closePopup();
  clearSolo();
  soloId = s.packages[0].id;
  renderSolo('Calculando a rota...');
  const from = await whereAmI();
  if (ask !== soloAsk) return;
  if (!from) return renderSolo('Não sei onde você está. Libere a localização e tente de novo.');
  const r = await routeTo(from, s, state.mode);
  if (ask !== soloAsk) return;
  const dist = r.m < 1000 ? `${Math.round(r.m / 10) * 10} m` : `${(r.m / 1000).toFixed(1)} km`;
  solo = {
    line: L.polyline(r.line, { color: '#1a73e8', weight: 6, opacity: .85 }).addTo(map),
    text: `${title(s.addr)} · ${dist}` + (r.min != null ? ` · ~${Math.max(1, Math.round(r.min))} min` : ' · em linha reta'),
  };
  renderSolo();
  following = follow && !!me;
  renderFollow();
  if (following) map.setView(me.dot.getLatLng(), 17);
  else map.fitBounds(solo.line.getBounds(), { padding: [50, 50], maxZoom: 17 });
}

function pinPopup(s, n) {
  const open = s.packages.filter(p => p.status !== 'entregue');
  const todo = toDeliver(s) ? s.packages.filter(p => p.status === 'pendente') : [];
  const act = fn => () => { map.closePopup(); fn(); };
  const buttons = pkgs => el('div', { className: 'pin-acts' },
    el('button', { type: 'button', className: 'btn ok', textContent: 'Entregue', onclick: act(() => deliver(pkgs)) }),
    el('button', { type: 'button', className: 'btn no', textContent: 'Não entregue', onclick: act(() => notDelivered(pkgs)) }),
  );
  return el('div', { className: 'pin-info' },
    el('small', { textContent: `Parada ${n} · sacola ${unitOf(s)}` }),
    el('b', { textContent: title(s.addr) }),
    (s.addr.bairro || s.addr.cep) && el('small', { textContent: [s.addr.bairro, s.addr.cep].filter(Boolean).join(' · ') }),
    ...open.flatMap(p => todo.length > 1 && todo.includes(p) ? [pkgInfo(p), buttons([p])] : [pkgInfo(p)]),
    todo.length === 1 && buttons(todo),
    todo.length > 1 && el('button', { type: 'button', className: 'btn ok', textContent: `Entreguei os ${todo.length} pacotes`, onclick: act(() => deliver(todo)) }),
    isPending(s) && el('button', { type: 'button', className: 'btn primary', textContent: 'Rota até aqui', onclick: () => routeToStop(s) }),
    isPending(s) && el('a', { className: 'out', textContent: 'Abrir no Google Maps', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/dir/?api=1&travelmode=${MODES[state.mode].maps}&destination=${encodeURIComponent(destination(s))}` }),
  );
}

// Modo entrega: o mesmo mapa, levado para uma camada em tela cheia e devolvido ao sair.
const mapHome = document.createComment('mapa');
function fullMap(on) {
  if (on === !$('#mapfull').hidden) return;
  const node = $('#map');
  if (on) {
    node.before(mapHome);
    $('#mapfull').prepend(node);
    $('#mapfull').hidden = false;
  } else {
    mapHome.replaceWith(node);
    $('#mapfull').hidden = true;
    soloAsk++;
    clearSolo();
  }
  syncWatch();
  map.invalidateSize();
  if (!on) following = false;
  fit();
}
$('#btn-full').onclick = () => fullMap(true);
$('#full-close').onclick = () => fullMap(false);
$('#full-route').onclick = async () => {
  soloAsk++;
  clearSolo();
  if (!state.line) {
    renderSolo('Calculando a melhor rota...');
    const from = state.start?.manual ? state.start : await whereAmI();
    if (!from) return renderSolo('Não sei onde você está. Libere a localização e tente de novo.');
    if (!state.start?.manual) setStart(from.lat, from.lon);
    await generateRoute();
    renderSolo(state.line ? '' : 'Não consegui gerar a rota.');
  }
  if (!state.line) return;
  if (me) {
    following = true;
    map.setView(me.dot.getLatLng(), 17);
  }
  renderFollow();
};
$('#solo button').onclick = () => { soloAsk++; clearSolo(); };

map.on('click', e => {
  if (!picking) return;
  picking = false;
  $('#map').classList.remove('picking');
  setStart(e.latlng.lat, e.latlng.lng, true);
  status('');
});

// Onde a pessoa está agora. O GPS só fica ligado com o mapa na tela, para não gastar bateria.
// fresh: a posição em `me` chegou desde que o GPS foi ligado. Antes disso ela é de onde a pessoa estava.
let watchId = null, me = null, fresh = false, following = false, gpsDenied = false;
const followBtn = el('button', { type: 'button', className: 'follow' });
L.DomEvent.disableClickPropagation(followBtn);
const followControl = L.control({ position: 'bottomright' });
followControl.onAdd = () => followBtn;
followControl.addTo(map);

function renderFollow() {
  followBtn.textContent = gpsDenied ? 'Localização bloqueada' : !me ? 'Procurando você...' : following ? 'Acompanhando' : 'Me acompanhar';
  followBtn.classList.toggle('on', following && !!me);
}
followBtn.onclick = () => {
  if (gpsDenied) return status('O celular não deixou o app ver sua localização. Libere a localização desse site nas permissões do navegador.', 'bad');
  following = !following;
  if (following && me) map.setView(me.dot.getLatLng(), Math.max(map.getZoom(), 17));
  renderFollow();
};
// Arrastou o mapa: a pessoa quer olhar outro lugar.
map.on('dragstart', () => { following = false; renderFollow(); });

function onPosition({ coords }) {
  const at = [coords.latitude, coords.longitude];
  gpsDenied = false;
  fresh = true;
  if (me) {
    me.dot.setLatLng(at);
    me.area.setLatLng(at).setRadius(coords.accuracy);
  } else {
    me = {
      area: L.circle(at, { radius: coords.accuracy, stroke: false, fillColor: '#1a73e8', fillOpacity: .12, interactive: false }).addTo(map),
      dot: L.marker(at, { icon: L.divIcon({ className: 'me', iconSize: [18, 18] }), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map),
    };
  }
  if (following) map.panTo(at);
  renderFollow();
}

function syncWatch() {
  const want = document.visibilityState === 'visible' && $('#map').offsetParent !== null && !!navigator.geolocation && isSecureContext;
  followBtn.hidden = !navigator.geolocation || !isSecureContext;
  if (want && watchId == null) {
    renderFollow();
    watchId = navigator.geolocation.watchPosition(onPosition, e => {
      if (e.code !== e.PERMISSION_DENIED) return;
      gpsDenied = true;
      renderFollow();
    }, { enableHighAccuracy: true, maximumAge: 5000 });
  } else if (!want && watchId != null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    fresh = false;
  }
}
document.addEventListener('visibilitychange', syncWatch);

function fit() {
  // Enquanto o mapa acompanha a pessoa, nada puxa ele de volta para a rota inteira.
  if (following && me) return;
  if ($('#tab-entregar').hidden) return;
  const pts = state.stops.filter(s => s.lat != null).map(s => [s.lat, s.lon]);
  if (state.start) pts.push([state.start.lat, state.start.lon]);
  if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
}

const icon = (text, cls = '') => L.divIcon({ className: `pin ${cls}`, html: text, iconSize: [28, 28] });

// ---------- tela ----------

const BADGES = {
  buscando: ['procurando no mapa...', 'warn'],
  exata: ['local exato', ''],
  manual: ['pino ajustado por você', ''],
  rua: ['achei a rua, confira o pino', 'warn'],
  cep: ['aproximado pelo CEP, confira o pino', 'warn'],
  bairro: ['só achei o bairro, arraste o pino', 'bad'],
  nao: ['não achei, edite o endereço', 'bad'],
};

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function title(a) {
  return [a.rua || '(sem rua)', a.numero || 's/n'].join(', ');
}

function badges(s) {
  const [label, cls] = BADGES[s.precision] ?? BADGES.nao;
  return el('div', { className: 'badges' },
    el('span', { className: `badge ${cls}`, textContent: label }),
    s.duvida && el('span', { className: 'badge bad', textContent: 'etiqueta difícil de ler, confira' }),
  );
}

function moveSelect(s, g) {
  const units = [...new Set(state.stops.filter(o => groupOf(o) === g && o.trecho).map(o => o.trecho))]
    .sort((a, b) => a.localeCompare(b, 'pt', { numeric: true }));
  const next = String(Math.max(0, ...units.map(u => parseInt(u) || 0)) + 1);
  const select = el('select', {},
    ...units.map(u => el('option', { value: u, textContent: g + u, selected: u === s.trecho })),
    el('option', { value: next, textContent: `Novo trecho (${g + next})` }),
  );
  select.onchange = () => {
    s.trecho = select.value;
    clearRoute();
    save();
    render();
  };
  return el('label', { className: 'move' }, 'Mover para', select);
}

function sidesToggle(g) {
  const input = el('input', { type: 'checkbox', checked: !!state.sides[g] });
  input.onchange = async () => {
    if (!await confirmar(`Isso refaz os trechos da rua ${g}. Se as sacolas dela já estavam prontas, vai precisar separar de novo.`)) {
      input.checked = !input.checked;
      return;
    }
    state.sides[g] = input.checked;
    divideGroup(g);
    $('#signal').hidden = true;
    clearRoute();
    save();
    render();
  };
  return el('label', { className: 'sides' }, input, 'Avenida movimentada: fazer um lado da rua por vez');
}

// O que mandamos para o Maps: o pino, se foi ajustado à mão; senão o endereço com número, que o Google resolve melhor.
function destination(s) {
  const a = s.addr;
  return s.precision === 'manual' ? `${s.lat},${s.lon}`
    : [[a.rua, a.numero].filter(Boolean).join(', '), a.bairro, a.cidade, a.uf, a.cep].filter(Boolean).join(', ');
}

// Um link do Google Maps leva um destino e até 9 paradas antes dele. A origem fica de fora: o Maps usa onde a pessoa está.
const MAPS_STOPS = 10;
function routeLinks(stops) {
  const box = el('div', { className: 'maps-route' });
  for (let i = 0; i < stops.length; i += MAPS_STOPS) {
    const part = stops.slice(i, i + MAPS_STOPS).map(destination);
    const params = new URLSearchParams({ api: '1', travelmode: MODES[state.mode].maps, destination: part.pop() });
    if (part.length) params.set('waypoints', part.join('|'));
    const last = Math.min(i + MAPS_STOPS, stops.length);
    box.append(el('a', {
      className: 'btn', target: '_blank', rel: 'noopener',
      href: `https://www.google.com/maps/dir/?${params}`,
      textContent: stops.length <= MAPS_STOPS
        ? `Abrir a rota no Maps (${stops.length} paradas)`
        : `Abrir a rota no Maps · parte ${i / MAPS_STOPS + 1}: paradas ${i + 1} a ${last}`,
    }));
  }
  return box;
}

function navLinks(s) {
  const manual = s.precision === 'manual';
  const q = encodeURIComponent(destination(s));
  return el('div', { className: 'nav' },
    el('button', { type: 'button', className: 'btn primary wide', textContent: 'Ir pra próxima casa', onclick: () => {
      fullMap(true);
      if (s.lat != null) routeToStop(s, true);
      else renderSolo('Essa casa está sem posição no mapa. Confira o endereço em Editar.');
    } }),
    // Os apps de fora ficam como reserva.
    el('details', { className: 'outros-apps' },
      el('summary', { textContent: 'Abrir em outro app' }),
      el('div', { className: 'row' },
        el('a', { className: 'btn', textContent: 'Google Maps', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/dir/?api=1&travelmode=${MODES[state.mode].maps}&destination=${q}` }),
        // O Waze não tem navegação a pé.
        state.mode !== 'pe' && el('a', { className: 'btn', textContent: 'Waze', target: '_blank', rel: 'noopener', href: `https://waze.com/ul?${manual ? 'll' : 'q'}=${q}&navigate=yes` }),
      ),
    ),
  );
}

const names = s => [...new Set(s.packages.filter(p => p.status === 'pendente').map(p => p.nome || 'sem nome'))];

// O que o entregador precisa na porta: o número da casa e por quem chamar.
function callBox(s) {
  const who = names(s);
  return el('div', { className: 'call' },
    el('div', { className: 'house' },
      el('small', { textContent: 'Número' }),
      el('b', { textContent: s.addr.numero || 's/n' }),
    ),
    el('div', { className: 'who' },
      el('small', { textContent: who.length > 1 ? 'Chamar por' : 'Chamar' }),
      ...who.map(n => el('b', { textContent: n })),
    ),
  );
}

// Código do pacote com os 4 últimos dígitos em destaque, que é por onde se acha o pacote na sacola.
function codeTag(p) {
  if (!p.rastreio) return null;
  return el('span', { className: 'code-box' },
    el('span', { className: 'code-label', textContent: 'Código do pacote' }),
    el('span', { className: 'code' }, p.rastreio.slice(0, -4), el('b', { textContent: p.rastreio.slice(-4) })),
  );
}

function renderSearch() {
  $('#search-box').hidden = !state.stops.length;
  const box = $('#found');
  box.replaceChildren();
  const q = norm($('#search').value);
  if (q.length < 3) return;
  const hits = state.stops.flatMap(s => s.packages.map(p => ({ s, p })))
    .filter(({ p }) => [p.rastreio, ...(p.outros ?? []), p.nome, p.recebedor].some(v => norm(v).includes(q)));
  if (!hits.length) box.append(el('p', { textContent: 'Nenhum pacote com esse código ou nome.' }));
  const situacao = { pendente: 'falta entregar', entregue: 'entregue', nao: 'não entregue' };
  for (const { s, p } of hits.slice(0, 8)) {
    box.append(el('div', { className: 'hit' },
      el('span', { className: 'letter', textContent: unitOf(s) }),
      el('div', {},
        el('b', { textContent: `Sacola ${unitOf(s)} · ${situacao[p.status]}` }),
        el('span', { textContent: title(s.addr) }),
        pkgInfo(p),
      ),
    ));
  }
}

function pkgInfo(p) {
  return el('div', { className: 'info' },
    el('span', { className: 'who-line', textContent: p.nome || 'sem nome' }),
    codeTag(p),
    p.complemento && el('span', { className: 'detail', textContent: p.complemento }),
    p.recebedor && el('span', { className: 'receiver', textContent: `Se não estiver: entregar para ${p.recebedor}` }),
    p.por && p.status !== 'pendente' && el('span', { className: 'by', textContent: `${p.status === 'entregue' ? 'Entregue' : 'Marcado'} por ${p.por}` }),
    p.anterior && p.status === 'pendente' && el('span', { className: 'previous', textContent: `Tentativa anterior: ${p.anterior}` }),
  );
}

function setOwner(stops, com) {
  for (const s of stops) s.com = com;
  clearRoute();
  save();
  render();
}

function ownerRow(stops) {
  const mine = stops.every(s => s.com?.id === eu().id);
  return el('div', { className: 'owner' },
    el('span', { textContent: mine ? 'Você pegou essa sacola' : 'Ninguém pegou essa sacola ainda' }),
    el('button', mine
      ? { textContent: 'Soltar', onclick: () => setOwner(stops, null) }
      : { textContent: 'Pegar sacola', onclick: () => setOwner(stops, eu()) }),
  );
}

// O que outra pessoa pegou sai da lista. Fica só esta linha recolhida, para destravar se alguém pegou errado.
function othersBox(stops, open) {
  const units = new Map();
  for (const s of stops) units.set(unitOf(s), [...(units.get(unitOf(s)) ?? []), s]);
  const box = el('details', { className: 'group others', open },
    el('summary', {}, el('span', { className: 'name' },
      el('b', { textContent: plural(units.size, 'sacola com outra pessoa', 'sacolas com outras pessoas') }))));
  box.dataset.group = 'outros';
  for (const [unit, list] of units) {
    const who = [...new Set(list.map(s => s.com.nome || 'outra pessoa'))].join(' e ');
    box.append(el('div', { className: 'owner' },
      el('span', { textContent: `${unit} · ${list[0].addr.rua || 'sem rua'} · com ${who}` }),
      el('button', { textContent: 'Pegar pra mim', onclick: async () => {
        const ids = new Set(list.flatMap(s => s.packages.map(p => p.id)));
        if (await confirmar(`Essa sacola está com ${who}. Pegar pra você?`, 'Pegar')) setOwner(state.stops.filter(s => s.packages.some(p => ids.has(p.id))), eu());
      } }),
    ));
  }
  return box;
}

function renderGroups() {
  const byGroup = new Map();
  const others = [];
  for (const s of state.stops) {
    // Entregue sai do Organizar; continua no Resumo.
    if (s.packages.every(p => p.status === 'entregue')) continue;
    if (withOther(s)) { others.push(s); continue; }
    const g = groupOf(s);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(s);
  }
  const box = $('#groups');
  const open = new Set([...box.querySelectorAll('details[open]')].map(d => d.dataset.group));
  box.replaceChildren();

  const left = list => list.reduce((n, s) => n + s.packages.filter(p => p.status !== 'entregue').length, 0);
  const letters = [...byGroup.keys()].sort((a, b) => (a === '?') - (b === '?') || a.length - b.length || a.localeCompare(b));
  for (const g of letters) {
    const stops = byGroup.get(g).slice().sort((x, y) => byUnit(x, y) || byNumber(x, y));
    const divided = stops.some(s => s.trecho);
    const count = left(stops);
    const a = stops[0].addr;
    const worst = g === '?' || stops.some(s => severity(s) === 'bad') ? 'bad' : stops.some(s => severity(s) === 'warn') ? 'warn' : 'ok';
    const details = el('details', { className: `group ${worst}`, open: open.has(g) },
      el('summary', {},
        el('span', { className: 'letter', textContent: g }),
        el('span', { className: 'name' },
          el('b', { textContent: g === '?' ? 'Conferir endereço' : a.rua }),
          el('small', { textContent: g === '?' ? 'sem rua na leitura' : a.bairro }),
        ),
        el('span', { className: 'count', textContent: plural(count, 'pacote', 'pacotes') + (divided ? ` · ${plural(new Set(stops.map(unitOf)).size, 'sacola', 'sacolas')}` : '') }),
      ),
    );
    details.dataset.group = g;
    if (state.closed && g !== '?') details.append(sidesToggle(g));
    const shared = !!tarefas.atual().sala;
    if (shared && !divided) details.append(ownerRow(stops));
    let unit = null;
    for (const s of stops) {
      if (divided && unitOf(s) !== unit) {
        unit = unitOf(s);
        const inUnit = stops.filter(o => unitOf(o) === unit);
        details.append(el('div', { className: 'trecho' },
          el('b', { textContent: unit }),
          el('span', { textContent: describe(inUnit) }),
          el('span', { className: 'count', textContent: plural(left(inUnit), 'pacote', 'pacotes') }),
        ));
        if (shared) details.append(ownerRow(inUnit));
      }
      const item = el('div', { className: 'addr' },
        el('h3', { textContent: title(s.addr) }),
        el('p', { textContent: [s.addr.bairro, s.addr.cep].filter(Boolean).join(' · ') }),
        badges(s),
      );
      for (const p of s.packages) {
        if (p.status === 'entregue') continue;
        item.append(el('div', { className: 'pkg' },
          pkgInfo(p),
          el('button', { textContent: 'Editar', onclick: () => editPackage(s, p) }),
          el('button', { textContent: '✕', ariaLabel: 'Remover', onclick: () => removePackage(s, p) }),
        ));
      }
      if (divided) item.append(moveSelect(s, g));
      details.append(item);
    }
    box.append(details);
  }
  if (others.length) box.append(othersBox(others, open.has('outros')));
  $('#empty').hidden = byGroup.size > 0 || others.length > 0;
  $('#empty').textContent = state.stops.length ? 'Tudo entregue. Veja a aba Resumo.' : 'Nenhum pacote ainda. Tire uma foto da etiqueta.';
  $('#close-box').hidden = !byGroup.size;
  $('#in-max').value = state.max;
  $('#btn-go').hidden = !state.closed;
  $('#btn-close').textContent = state.closed ? 'Refazer a divisão das ruas' : 'Terminei de ler: dividir ruas longas';
}

function renderMap() {
  layer.clearLayers();
  if (state.start) L.marker([state.start.lat, state.start.lon], { icon: icon('▶', 'home') }).addTo(layer);
  $('#start-label').textContent = state.start ? 'Ponto de partida definido (preto no mapa)' : 'Ponto de partida: onde você estiver ao gerar a rota';

  state.stops.forEach((s, i) => {
    if (s.lat == null || withOther(s)) return;
    const pending = isPending(s);
    const cls = !pending ? (s.packages.some(p => p.status === 'nao') ? 'bad' : 'done') : { ok: '', warn: 'approx', bad: 'bad' }[severity(s)];
    // Paradas na mesma rua caem no mesmo ponto: afasta o desenho para nenhum pino sumir.
    const under = state.stops.slice(0, i).filter(o => o.lat === s.lat && o.lon === s.lon).length;
    const tag = el('span', {}, String(i + 1), el('small', { textContent: unitOf(s) }));
    L.marker([s.lat, s.lon + under * 0.00035], { icon: icon(tag, cls) })
      .bindPopup(() => pinPopup(s, i + 1), { maxWidth: 260, minWidth: 210 })
      .addTo(layer);
  });
}

function setMode(key) {
  if (key === state.mode) return;
  // No mapa grande, o que estava desenhado é refeito no modo novo.
  const full = !$('#mapfull').hidden;
  const hadLine = !!state.line;
  const target = solo && state.stops.find(s => isPending(s) && s.packages.some(p => p.id === soloId));
  state.mode = key;
  clearRoute();
  save();
  render();
  if (!full) return;
  if (target) routeToStop(target, following);
  else if (hadLine) generateRoute();
}

function renderModes() {
  for (const box of [$('#modes'), $('#full-modes')]) {
    box.replaceChildren(...Object.entries(MODES).map(([key, m]) => el('button', {
      type: 'button',
      textContent: m.label,
      className: key === state.mode ? 'on' : '',
      onclick: () => setMode(key),
    })));
  }
}

function renderDelivery() {
  const box = $('#current');
  const list = $('#queue');
  box.replaceChildren();
  list.replaceChildren();
  const pending = state.stops.filter(toDeliver);
  const mineTotal = state.stops.filter(isMine);

  // Com a rota pronta, a tela é da entrega; mapa e ajustes ficam atrás de um botão.
  $('#btn-full').hidden = !pending.length;
  $('#btn-reset-map').hidden = !(state.start || state.line || state.routed || movedPins().length);
  const focused = state.routed && pending.length > 0;
  $('#btn-panel').hidden = !focused;
  $('#btn-panel').textContent = panelOpen ? 'Fechar mapa e rota' : 'Mapa e rota';
  $('#panel').hidden = focused && !panelOpen;

  if (!pending.length) {
    const free = state.stops.filter(s => isPending(s) && !s.com);
    if (tarefas.atual().sala && free.length) {
      const n = new Set(free.map(unitOf)).size;
      box.append(
        el('p', { className: 'empty', textContent: 'Aqui aparecem as sacolas que você pegar. Escolha as suas na aba Organizar.' }),
        el('button', { className: 'btn wide', textContent: n === 1 ? 'Pegar a sacola que está livre' : `Pegar as ${n} sacolas que estão livres`, onclick: () => setOwner(free, eu()) }),
      );
      return;
    }
    box.append(el('p', { className: 'empty', textContent: state.stops.some(isPending)
      ? 'O que falta está com outra pessoa.'
      : state.stops.length
      ? 'Todas as paradas foram finalizadas. Veja a aba Resumo.'
      : 'Nenhum pacote ainda. Comece pela aba Organizar.' }));
    return;
  }

  const s = pending[0];
  const unit = unitOf(s);
  const bag = mineTotal.filter(o => unitOf(o) === unit);
  const all = mineTotal.flatMap(o => o.packages);
  const done = all.filter(p => p.status !== 'pendente').length;
  const min = state.unitMin?.[unit];
  const bar = el('i');
  bar.style.width = `${100 * done / all.length}%`;
  box.append(el('div', { className: 'bag' },
    el('span', { className: 'letter', textContent: unit }),
    el('div', { className: 'grow' },
      el('b', { textContent: `Pegue a sacola ${unit}` }),
      el('small', { textContent: [bag[0].addr.rua, s.trecho && describe(bag)].filter(Boolean).join(' · ') }),
      el('small', { textContent: `${done} de ${plural(all.length, 'pacote', 'pacotes')}` +
        (min != null ? ` · ~${Math.max(1, Math.round(min))} min ${MODES[state.mode].verb}` : '') }),
      el('div', { className: 'progress' }, bar),
    ),
  ));
  const open = s.packages.filter(p => p.status === 'pendente');
  const card = el('div', { className: 'card' },
    el('small', { textContent: `Próxima parada · ${mineTotal.length - pending.length + 1} de ${mineTotal.length} · sacola ${unit}` }),
    el('h2', { textContent: title(s.addr) }),
    el('p', { textContent: [s.addr.bairro, s.addr.cep].filter(Boolean).join(' · ') }),
    callBox(s),
  );
  // Os botões do pacote ficam presos embaixo, no alcance do polegar. Com vários pacotes, cada um tem os seus.
  const single = open.length === 1;
  for (const p of open) {
    card.append(el('div', { className: 'deliver' },
      pkgInfo(p),
      el('div', { className: single ? 'dock' : 'row' },
        el('button', { className: 'ok', textContent: 'Entregue', onclick: () => deliver([p]) }),
        el('button', { className: 'no', textContent: 'Não entregue', onclick: () => notDelivered([p]) }),
      ),
    ));
  }
  if (!single) {
    card.append(el('div', { className: 'dock' },
      el('button', { className: 'ok', textContent: `Entreguei os ${open.length} pacotes`, onclick: () => deliver(open) })));
  }
  card.append(badges(s), navLinks(s));
  const bagLeft = pending.filter(o => unitOf(o) === unit);
  if (bagLeft.length > 1) card.querySelector('.outros-apps').append(routeLinks(bagLeft));
  if (pending.length > 1) {
    card.append(el('button', { className: 'link', textContent: 'Pular por agora (vai pro fim da fila)', onclick: () => {
      state.stops = [...state.stops.filter(o => o !== s), s];
      clearRoute();
      save();
      render();
    } }));
  }
  box.append(card);

  if (pending.length > 1) list.append(el('li', { className: 'head', textContent: 'Depois' }));
  pending.slice(1).forEach((n, i) => {
    const pkgs = n.packages.filter(p => p.status === 'pendente');
    list.append(el('li', { className: 'next' },
      el('div', { className: 'top' },
        el('span', { className: 'letter small', textContent: unitOf(n) }),
        el('span', { className: 'name' },
          el('small', { textContent: `Parada ${mineTotal.length - pending.length + i + 2} · sacola ${unitOf(n)} · ${plural(pkgs.length, 'pacote', 'pacotes')}` }),
          el('b', { textContent: title(n.addr) }),
          (n.addr.bairro || n.addr.cep) && el('small', { textContent: [n.addr.bairro, n.addr.cep].filter(Boolean).join(' · ') }),
        ),
        el('button', { textContent: 'Ir agora', onclick: () => {
          state.stops = [n, ...state.stops.filter(o => o !== n)];
          clearRoute();
          save();
          render();
        } }),
      ),
      ...pkgs.map(pkgInfo),
    ));
  });
}

// Não entregues escolhidos para uma nova tentativa. O que não foi tocado segue o padrão do motivo.
const retryChoice = new Map();
const wantsRetry = p => retryChoice.get(p.id) ?? !['Cliente recusou', 'Área de risco'].includes(p.motivo);

function backToQueue(pkgs) {
  for (const p of pkgs) {
    if (p.status === 'nao') p.anterior = p.motivo;
    retryChoice.delete(p.id);
  }
  clearRoute();
  setPackages(pkgs, 'pendente');
}

function retrySection(items) {
  if (!items.length) return null;
  const box = el('div', {}, el('h2', { textContent: 'Não entregues' }),
    el('p', { className: 'hint', textContent: 'Marque os que você quer tentar entregar de novo.' }));
  const go = el('button', { className: 'wide primary' });
  const update = () => {
    const n = items.filter(({ p }) => wantsRetry(p)).length;
    go.disabled = !n;
    go.textContent = n ? `Reorganizar e entregar de novo (${n})` : 'Marque ao menos um pacote';
  };
  for (const { s, p } of items) {
    const check = el('input', { type: 'checkbox', checked: wantsRetry(p) });
    check.onchange = () => { retryChoice.set(p.id, check.checked); update(); };
    box.append(el('label', { className: 'result pick' }, check,
      el('div', {},
        el('b', { textContent: title(s.addr) }),
        el('small', { textContent: p.motivo }),
        pkgInfo(p),
      )));
  }
  go.onclick = () => {
    backToQueue(items.map(x => x.p).filter(wantsRetry));
    showTab('entregar');
    restartRoute();
  };
  update();
  box.append(go);
  return box;
}

// Nova tentativa começa de onde a pessoa está agora. Sem GPS, usa o último ponto de partida.
function restartRoute() {
  if (!navigator.geolocation || !isSecureContext) return generateRoute();
  status('Pegando sua localização...');
  navigator.geolocation.getCurrentPosition(
    p => { setStart(p.coords.latitude, p.coords.longitude); generateRoute(); },
    () => generateRoute(),
    { enableHighAccuracy: true, timeout: 10000 },
  );
}

function renderReport() {
  const box = $('#report');
  box.replaceChildren();
  const all = state.stops.flatMap(s => s.packages.map(p => ({ s, p })));
  if (!all.length) {
    box.append(el('p', { className: 'empty', textContent: 'O resumo aparece aqui quando houver pacotes.' }));
    return;
  }
  const of = st => all.filter(x => x.p.status === st);
  const [ok, no, left] = [of('entregue'), of('nao'), of('pendente')];
  const tile = (n, label, cls) => el('div', { className: `tile ${cls}` }, el('b', { textContent: n }), el('span', { textContent: label }));
  box.append(el('div', { className: 'tiles' },
    tile(ok.length, 'entregues', 'ok'), tile(no.length, 'não entregues', 'no'), tile(left.length, 'faltam', '')));

  const section = (heading, items, action) => {
    if (!items.length) return;
    box.append(el('h2', { textContent: heading }));
    for (const { s, p } of items) {
      box.append(el('div', { className: 'result' },
        el('div', {},
          el('b', { textContent: title(s.addr) }),
          p.motivo && el('small', { textContent: p.motivo }),
          pkgInfo(p),
        ),
        el('button', { textContent: action, onclick: () => backToQueue([p]) }),
      ));
    }
  };
  const retry = retrySection(no);
  if (retry) box.append(retry);
  section('Entregues', ok, 'Desfazer');

  const copy = el('button', { className: 'wide', textContent: 'Copiar resumo para o WhatsApp' });
  copy.onclick = async () => {
    const text = [
      `Entregues: ${ok.length} · Não entregues: ${no.length} · Faltam: ${left.length}`,
      ...no.map(({ s, p }) => `- ${p.rastreio ? p.rastreio + ' · ' : ''}${title(s.addr)} (${p.nome || 'sem nome'}): ${p.motivo}`),
    ].join('\n');
    if (await copyText(text)) copy.textContent = 'Resumo copiado';
    else status('Não consegui copiar neste navegador.', 'bad');
  };
  box.append(copy, el('button', { className: 'link', textContent: tarefas.atual().sala ? 'Sair dessa tarefa compartilhada' : 'Encerrar o dia e apagar todos os pacotes', onclick: clearAll }));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Em http (teste pelo wifi) o navegador não libera a API de clipboard.
    const t = el('textarea', { value: text });
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

function render() {
  renderGroups();
  renderModes();
  renderMap();
  renderDelivery();
  renderReport();
  renderSearch();
  renderAlerts();
  syncWatch();
}

function showTab(name) {
  hideToast();
  for (const b of $('#tabs').children) b.classList.toggle('on', b.dataset.tab === name);
  for (const t of ['organizar', 'entregar', 'resumo']) $(`#tab-${t}`).hidden = t !== name;
  renderAlerts();
  syncWatch();
  if (name === 'entregar') {
    map.invalidateSize();
    fit();
  }
}

// ---------- ações ----------

$('#search').oninput = renderSearch;
$('#btn-go').onclick = () => { status(''); showTab('entregar'); scrollTo(0, 0); };
$('#btn-panel').onclick = () => {
  panelOpen = !panelOpen;
  render();
  if (panelOpen) { map.invalidateSize(); fit(); }
};

const editForm = $('#dlg-edit form');
editForm.addEventListener('submit', e => {
  if (e.submitter?.value !== 'ok') return;
  if (editForm.elements.rua.value.trim() || editForm.elements.cep.value.trim()) return;
  // Sem rua nem CEP não há pacote: a janela fica aberta, para não perder o que já foi digitado.
  e.preventDefault();
  const note = $('#edit-note');
  note.hidden = false;
  note.textContent = 'Preencha pelo menos a rua ou o CEP para salvar.';
  note.scrollIntoView({ block: 'nearest' });
  editForm.elements.cep.focus();
});

// Tocar fora de uma janela fecha ela. O toque precisa começar e terminar fora, para não fechar ao selecionar texto.
let editBefore = '';
const editValues = () => JSON.stringify([...new FormData(editForm)].filter(([, v]) => typeof v === 'string'));
for (const dlg of document.querySelectorAll('dialog')) {
  const outside = e => {
    const r = dlg.getBoundingClientRect();
    return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let startedOutside = false;
  dlg.addEventListener('pointerdown', e => { startedOutside = outside(e); });
  dlg.addEventListener('click', async e => {
    if (!startedOutside || !outside(e)) return;
    startedOutside = false;
    if (dlg.id === 'dlg-edit' && editValues() !== editBefore && !await confirmar('Sair sem salvar o que você escreveu?', 'Sair sem salvar')) return;
    if (dlg.id === 'dlg-print' && !await confirmar('Sair sem adicionar os pacotes desse print?', 'Sair')) return;
    dlg.close('cancel');
  });
}
editForm.elements.cep.oninput = async e => {
  const cep = e.target.value.replace(/\D/g, '');
  if (cep.length !== 8) return;
  const addr = await lookupCep(cep);
  if (!addr || e.target.value.replace(/\D/g, '') !== cep) return;
  // Só preenche o que está vazio: o que a pessoa escreveu vale mais.
  for (const k of ['rua', 'bairro', 'cidade', 'uf']) if (!editForm.elements[k].value && addr[k]) editForm.elements[k].value = addr[k];
};
$('#in-scan').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const note = $('#edit-note');
  note.hidden = false;
  note.textContent = 'Lendo o código de barras...';
  const codes = await readBarcodes(file);
  if (codes.length === 1) {
    editForm.elements.rastreio.value = codes[0];
    note.textContent = 'Código lido: ' + codes[0];
  } else {
    note.textContent = codes.length ? 'Apareceu mais de um código na foto. Chegue mais perto de um só.' : 'Não achei o código. Tente mais perto e com luz.';
  }
};
window.addEventListener('online', () => { renderAlerts(); retryQueue(true); });
window.addEventListener('offline', renderAlerts);
setInterval(async () => {
  if ((await queue.list().catch(() => [])).some(i => i.auto)) retryQueue(true);
}, 60000);
$('#tabs').onclick = e => e.target.dataset.tab && showTab(e.target.dataset.tab);
$('#in-camera').onchange = e => handleFiles(e.target);
$('#in-galeria').onchange = e => handleFiles(e.target);
$('#in-print').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  handlePrints(files);
};
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
$('#btn-manual').onclick = async () => {
  const d = await editDialog({ cidade: 'Salvador', uf: 'BA' });
  if (!d || !(d.rua || d.cep)) return;
  learn(addrOf(d), true);
  const stop = addPackage(d, false);
  if (stop) signal(stop);
  else status('Esse pacote já estava na lista.');
};

$('#in-max').onchange = e => {
  state.max = Math.min(200, Math.max(3, parseInt(e.target.value) || 20));
  e.target.value = state.max;
  save();
};
$('#btn-close').onclick = async () => {
  if (state.closed && !await confirmar('Isso refaz os trechos de todas as ruas. Se as sacolas já estavam prontas, vai precisar separar de novo.')) return;
  state.closed = true;
  for (const g of new Set(state.stops.map(groupOf))) if (g !== '?') divideGroup(g);
  $('#signal').hidden = true;
  const units = new Map();
  for (const s of state.stops) if (s.trecho) units.set(groupOf(s), (units.get(groupOf(s)) ?? new Set()).add(unitOf(s)));
  clearRoute();
  save();
  render();
  status(units.size
    ? [...units].map(([g, u]) => `Separe o grupo ${g} em ${u.size} sacolas`).join(' · ') + '. Toque no grupo para ver o que vai em cada uma.'
    : 'Nenhuma rua precisou ser dividida. É uma sacola por rua.', 'ok');
};

$('#btn-gps').onclick = () => {
  if (!navigator.geolocation || !isSecureContext) {
    status('O GPS só funciona com o app em https. Por enquanto use "Marcar no mapa".');
    return;
  }
  status('Pegando sua localização...');
  navigator.geolocation.getCurrentPosition(
    p => { status(''); setStart(p.coords.latitude, p.coords.longitude); fit(); },
    () => status('Não consegui sua localização. Use "Marcar no mapa".', 'bad'),
    { enableHighAccuracy: true, timeout: 15000 },
  );
};

$('#btn-pick').onclick = () => {
  picking = true;
  $('#map').classList.add('picking');
  status('Toque no mapa onde a rota começa.');
};

$('#btn-route').onclick = async () => {
  if (state.start?.manual || !navigator.geolocation || !isSecureContext) return generateRoute();
  const btn = $('#btn-route');
  btn.disabled = true;
  status('Pegando sua localização...');
  const from = await whereAmI();
  btn.disabled = false;
  if (from && from !== state.start) setStart(from.lat, from.lon);
  generateRoute();
};
$('#btn-reset-map').onclick = resetMap;

async function generateRoute() {
  const btn = $('#btn-route');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    status('Aguardando localizar os endereços...');
    await geoQueue;
    if (!state.start) return status('Defina o ponto de partida primeiro (localização ou marcar no mapa).');
    const open = state.stops.filter(toDeliver);
    // Pré-ordena por sacola e número: quando várias casas caem no mesmo ponto do mapa, saem em ordem de numeração.
    const ok = open.filter(s => s.lat != null).sort((x, y) => byUnit(x, y) || byNumber(x, y));
    const lost = open.filter(s => s.lat == null);
    if (!ok.length) return status('Não tem nenhuma parada localizada para roteirizar.', 'bad');

    status('Calculando a melhor ordem...');
    const r = await bestRoute(state.start, ok, unitOf, state.mode);
    // Refiltra o estado de agora: a sincronização pode ter trazido paradas enquanto a rota era calculada.
    const ordered = r.ordered.filter(s => state.stops.includes(s));
    const placed = new Set([...ordered, ...lost]);
    state.stops = [...state.stops.filter(s => !placed.has(s)), ...ordered, ...lost.filter(s => state.stops.includes(s))];
    clearRoute();
    state.unitMin = r.unitMin;
    state.line = r.line;
    state.routed = true;
    panelOpen = false;
    const pkgs = ok.reduce((n, s) => n + s.packages.filter(p => p.status === 'pendente').length, 0);
    state.summary = `${plural(ok.length, 'parada', 'paradas')} · ${plural(pkgs, 'pacote', 'pacotes')}` +
      (r.km != null ? ` · ${r.km.toFixed(1)} km · ~${Math.round(r.min)} min ${MODES[state.mode].verb}` : ' · rota em linha reta (sem serviço de ruas)');
    drawRoute();
    save();
    render();
    fit();
    scrollTo(0, 0);
    status(lost.length ? `${plural(lost.length, 'parada ficou', 'paradas ficaram')} sem posição no mapa e foi pro fim da fila. Confira o endereço.` : '');
  } finally {
    btn.disabled = false;
  }
}

async function clearAll() {
  // Numa tarefa compartilhada, apagar aqui apagaria pra todo mundo: a pessoa só sai dela.
  if (tarefas.atual().sala) {
    if (!await confirmar('Sair dessa tarefa? Ela some deste celular e continua com as outras pessoas.', 'Sair')) return;
    await queue.clear();
    syncSoon = () => {};
    tarefas.apagar(tarefas.atual().id);
    return location.reload();
  }
  const left = state.stops.flatMap(s => s.packages).filter(p => p.status === 'pendente').length;
  const photos = (await queue.list().catch(() => [])).length;
  const warn = [
    left && `Ainda ${left === 1 ? 'falta 1 pacote' : `faltam ${left} pacotes`} para entregar.`,
    photos && `${photos === 1 ? 'Tem 1 foto' : `Tem ${photos} fotos`} aguardando leitura.`,
  ].filter(Boolean);
  if (!await confirmar(warn.length ? `${warn.join('\n')}\n\nApagar mesmo assim?` : 'Tudo resolvido. Apagar os pacotes e o resumo do dia?', 'Apagar')) return;
  state.routed = false;
  panelOpen = false;
  hideToast();
  queue.clear().then(renderQueue);
  state.stops = [];
  state.groups = {};
  state.closed = false;
  state.sides = {};
  $('#search').value = '';
  $('#signal').hidden = true;
  clearRoute();
  status('');
  save();
  render();
  showTab('organizar');
}

function openConfig() {
  $('#cfg-server').hidden = !SERVIDOR;
  $('#cfg-direct').hidden = !!SERVIDOR;
  $('#cfg-code').value = config().codigo;
  $('#cfg-key').value = config().key;
  $('#cfg-model').value = config().model;
  $('#dlg-config').returnValue = '';
  $('#dlg-config').showModal();
}
$('#btn-config').onclick = openConfig;
$('#btn-ajuda').onclick = () => {
  $('#dlg-ajuda').showModal();
  $('#dlg-ajuda').scrollTop = 0;
};
$('#dlg-config').addEventListener('close', () => {
  if ($('#dlg-config').returnValue !== 'ok') return;
  localStorage.setItem('logrota.key', $('#cfg-key').value.trim());
  localStorage.setItem('logrota.codigo', $('#cfg-code').value.trim());
  renderAlerts();
  localStorage.setItem('logrota.model', $('#cfg-model').value.trim());
  status('');
  // Com chave nova, as fotos que esperavam por ela podem ser lidas.
  if (hasAccess()) retryQueue(false);
});

// ---------- tarefas ----------

function renderTaskbar() {
  const t = tarefas.atual();
  $('#btn-tarefas b').textContent = t.nome;
  $('#btn-equipe').hidden = !SERVIDOR;
  $('#btn-equipe').textContent = t.sala ? 'Em equipe' : 'Trabalhar junto';
}

function renderTasks() {
  $('#task-list').replaceChildren(...tarefas.lista().map(t => {
    const { total, faltam } = tarefas.andamento(t.id);
    const info = [t.sala && 'em equipe', total ? `${faltam} de ${plural(total, 'pacote', 'pacotes')} pra entregar` : 'sem pacotes'].filter(Boolean).join(' · ');
    const current = t.id === tarefas.atual().id;
    return el('div', { className: `task ${current ? 'on' : ''}` },
      el('button', { type: 'button', className: 'open', onclick: () => current ? $('#dlg-tarefas').close() : tarefas.abrir(t.id) },
        t.nome, el('small', { textContent: info })),
      current && el('button', { type: 'button', textContent: 'Renomear', onclick: async () => {
        const nome = (await perguntar('Nome da tarefa', t.nome))?.trim();
        if (!nome) return;
        tarefas.mudar({ nome: nome.slice(0, 60) });
        renderTasks();
        renderTaskbar();
      } }),
      !current && el('button', { type: 'button', className: 'no', textContent: 'Apagar', onclick: async () => {
        const aviso = t.sala ? 'Ela some deste celular e continua com as outras pessoas.' : faltam ? `Ainda tem ${plural(faltam, 'pacote', 'pacotes')} pra entregar nela.` : 'Os pacotes dela serão apagados.';
        if (!await confirmar(`Apagar "${t.nome}"? ${aviso}`, 'Apagar')) return;
        tarefas.apagar(t.id);
        renderTasks();
      } }),
    );
  }));
}

$('#btn-tarefas').onclick = () => {
  renderTasks();
  $('#task-new').value = '';
  $('#dlg-tarefas').returnValue = '';
  $('#dlg-tarefas').showModal();
};
$('#dlg-tarefas').addEventListener('close', () => {
  if ($('#dlg-tarefas').returnValue !== 'novo') return;
  const nome = $('#task-new').value.trim();
  if (!nome) return;
  tarefas.criar(nome);
  location.reload();
});

// ---------- trabalhar junto ----------

const roomLink = () => `${location.origin}${location.pathname}#tarefa=${tarefas.atual().sala}`;
function renderTeam(msg = '') {
  const sala = tarefas.atual().sala;
  $('#team-link-box').hidden = !sala;
  if (sala) $('#team-link').value = roomLink();
  $('#team-go').textContent = sala ? 'Copiar link' : 'Criar link';
  $('#team-msg').hidden = !msg;
  $('#team-msg').textContent = msg;
}
$('#btn-equipe').onclick = () => {
  $('#team-name').value = eu().nome;
  renderTeam();
  $('#dlg-equipe').showModal();
};
$('#dlg-equipe').addEventListener('close', () => {
  localStorage.setItem('logrota.nome', $('#team-name').value.trim().slice(0, 60));
});
$('#team-go').onclick = async () => {
  const nome = $('#team-name').value.trim();
  if (!nome) return renderTeam('Escreva o seu nome, é o que os outros vão ver.');
  localStorage.setItem('logrota.nome', nome.slice(0, 60));
  if (tarefas.atual().sala) return renderTeam(await copyText(roomLink()) ? 'Link copiado. Mande pra quem vai trabalhar com você.' : 'Não consegui copiar sozinho. Segure no link pra copiar.');
  if (!hasAccess()) return renderTeam('Primeiro você precisa do seu acesso ao Rotaxé.');
  $('#team-go').disabled = true;
  try {
    tarefas.mudar({ sala: await criarSala(tarefas.atual().nome) });
    renderTaskbar();
    render();
    runSync();
    renderTeam('Pronto. Copie o link e mande pra quem vai trabalhar com você.');
  } catch (e) {
    renderTeam(e instanceof TypeError ? 'Sem internet. Tente de novo com sinal.' : e.message);
  } finally {
    $('#team-go').disabled = false;
  }
};

let syncing = false, syncAgain = false, syncTimer, syncError = '';
async function runSync() {
  const sala = tarefas.atual().sala;
  if (!sala || !SERVIDOR || !hasAccess() || !navigator.onLine) return;
  if (syncing) { syncAgain = true; return; }
  // Com uma janela aberta, espera: a pessoa pode estar editando um pacote.
  if (document.querySelector('dialog[open]:not(#dlg-equipe)')) return;
  syncing = true;
  const before = JSON.stringify(state.sync);
  try {
    const { mudou, nome } = await sincronizar(sala, state);
    if (nome && tarefas.atual().nome === 'Tarefa compartilhada') { tarefas.mudar({ nome }); renderTaskbar(); }
    if (mudou || JSON.stringify(state.sync) !== before) persist();
    if (mudou) { render(); fit(); }
    if (syncError) { syncError = ''; status(''); }
  } catch (e) {
    // Falha de sinal não incomoda: tenta de novo sozinho. Acesso cancelado ou tarefa apagada, avisa.
    if ([401, 404].includes(e.status) && e.message !== syncError) status(`Essa tarefa não está sincronizando: ${syncError = e.message}.`, 'bad');
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; syncSoon(); }
  }
}
syncSoon = () => {
  if (!tarefas.atual().sala) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, 800);
};
setInterval(() => document.visibilityState === 'visible' && runSync(), 15000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && runSync());
window.addEventListener('online', runSync);
renderTaskbar();
runSync();
syncCeps();
window.addEventListener('online', syncCeps);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncCeps());
takeShared();

// Dados salvos pela versão anterior tinham "done" na parada e nenhum status no pacote.
for (const s of state.stops) {
  for (const p of s.packages) {
    p.status ??= s.done ? 'entregue' : 'pendente';
    p.motivo ??= '';
    tidy(p);
  }
  delete s.done;
}

// Uma busca interrompida por recarregar a página recomeça sozinha.
state.stops.filter(s => s.precision === 'buscando').forEach(locate);
render();
drawRoute();
save();
renderQueue();

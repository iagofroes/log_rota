// Painel de admin, pensado para dar suporte pelo celular: acessos, limites, links e estado da IA.
// A senha fica só na memória desta aba. Quem valida é sempre o servidor.
import { SERVIDOR } from './config.js';
import { confirmar, perguntar } from './aviso.js';

const $ = s => document.querySelector(s);
let senha = '';

function status(msg, tipo = 'warn') {
  const p = $('#status');
  p.hidden = !msg;
  p.className = `status ${tipo}`;
  p.textContent = msg || '';
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

async function api(path, { method = 'GET', body, admin = senha, headers = {} } = {}) {
  const res = await fetch(SERVIDOR + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(admin && { 'X-Admin': admin }), ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, dados: await res.json().catch(() => null) };
}

function mostrarLink(codigo, nome) {
  // O código vai depois do #: essa parte do endereço não é enviada a servidor nenhum ao abrir o link.
  const link = new URL(`./#codigo=${codigo}`, location.href).href;
  $('#link').value = link;
  const texto = `Oi ${nome}! Esse é o seu acesso ao Rotaxé, não passa pra ninguém.\n\n1. Segura no link e abre no Chrome (iPhone: Safari). Por dentro do WhatsApp não salva.\n2. Quando pedir a localização, toca em Permitir.\n3. Qualquer dúvida, tem o botão Ajuda no app.\n\n${link}`;
  $('#whatsapp').href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
  $('#novo').hidden = false;
  $('#novo').scrollIntoView({ block: 'center' });
}

// Uma ação num acesso. Servidor de antes dessas funções responde "não encontrado".
async function acao(path, body) {
  try {
    const r = await api(path, { method: 'POST', body });
    if (r.status === 200) return r.dados;
    status(r.status === 404 && r.dados?.erro === 'não encontrado' ? 'O servidor é de uma versão antiga e não sabe fazer isso. Publique o servidor de novo.' : r.dados?.erro ?? `erro ${r.status}`, 'bad');
  } catch {
    status('Não consegui falar com o servidor. Confira a internet.', 'bad');
  }
  return null;
}

const IA = {
  ok: ['ok', 'A IA está funcionando. Se alguém não consegue ler foto, o problema é o acesso ou o limite dessa pessoa.'],
  ocupada: ['warn', 'A IA está no limite de pedidos agora. Espere alguns minutos. Enquanto isso eles usam Ler sem IA ou Digitar.'],
  chave: ['bad', 'O Google recusou a sua chave. Cole uma nova em Chave da IA, logo abaixo.'],
  'sem-chave': ['bad', 'Não tem chave cadastrada. Cole uma em Chave da IA, logo abaixo.'],
  modelo: ['bad', 'O modelo de IA configurado não existe mais. Essa precisa do notebook: MODELO em servidor/wrangler.toml.'],
  fora: ['warn', 'A IA do Google não respondeu agora. Teste de novo em alguns minutos.'],
};
$('#testar-ia').onclick = async () => {
  const b = $('#testar-ia'), box = $('#ia');
  b.disabled = true;
  box.replaceChildren(el('p', { className: 'alert-box warn', textContent: 'Perguntando pra IA...' }));
  let tipo = 'bad', texto;
  try {
    const r = await api('/admin/ia');
    [tipo, texto] = IA[r.dados?.ia] ?? ['bad', r.status === 404 ? 'O servidor é de uma versão antiga e não sabe fazer esse teste. Publique o servidor de novo.' : r.dados?.erro ?? `erro ${r.status}`];
  } catch {
    texto = 'Não consegui falar com o servidor. Confira a internet.';
  }
  box.replaceChildren(el('p', { className: `alert-box ${tipo}`, textContent: texto }));
  b.disabled = false;
};

const ORIGEM = {
  painel: 'Em uso: a chave que você salvou por aqui.',
  cloudflare: 'Em uso: a chave cadastrada no Cloudflare.',
  nenhuma: 'Nenhuma chave cadastrada. A leitura com IA está parada.',
};
let geral = 0;
async function carregarConfig() {
  const r = await api('/admin/config').catch(() => null);
  if (r?.status !== 200) {
    $('#geral').textContent = $('#chave-atual').textContent = r?.status === 404 ? 'O servidor é de uma versão antiga. Publique o servidor de novo pra mexer nisso por aqui.' : 'Não consegui carregar agora.';
    return;
  }
  geral = r.dados.limite;
  $('#geral').textContent = `Hoje foram ${r.dados.hoje} de ${geral} fotos.`;
  $('#chave-atual').textContent = ORIGEM[r.dados.chave];
  $('#chave-cloudflare').hidden = r.dados.chave !== 'painel';
}

$('#mudar-geral').onclick = async () => {
  const v = await perguntar('Quantas fotos por dia, somando todo mundo?', String(geral || 1500));
  if (v === null || !await acao('/admin/config', { limite: +v })) return;
  status(`Limite geral agora é ${+v} fotos por dia.`, 'ok');
  carregarConfig();
};

$('#form-chave').onsubmit = async e => {
  e.preventDefault();
  const chave = $('#chave').value.trim();
  if (!chave) return status('Cole a chave nova primeiro.', 'bad');
  const b = e.submitter ?? $('#form-chave button');
  b.disabled = true;
  status('Testando a chave...');
  scrollTo(0, 0);
  if (await acao('/admin/config', { chave })) {
    $('#chave').value = '';
    status('Chave testada e salva. Já vale pra todo mundo.', 'ok');
    carregarConfig();
  }
  b.disabled = false;
};

$('#chave-cloudflare').onclick = async () => {
  if (!await confirmar('A chave salva por aqui é apagada e o app volta a usar a que está cadastrada no Cloudflare.', 'Voltar')) return;
  if (!await acao('/admin/config', { chave: null })) return;
  status('Pronto, usando a chave do Cloudflare.', 'ok');
  carregarConfig();
};

async function listar() {
  const { status: s, dados } = await api('/admin/codigos');
  if (s !== 200) throw new Error(dados?.erro ?? `erro ${s}`);
  const box = $('#lista');
  box.replaceChildren();
  if (!dados.codigos.length) box.append(el('p', { className: 'hint', textContent: 'Ninguém ainda.' }));
  for (const c of dados.codigos) {
    const uso = c.hoje / c.limite;
    box.append(el('div', { className: 'item' },
      el('div', {},
        el('b', { textContent: c.nome }),
        el('span', {
          className: `badge ${uso >= 1 ? 'bad' : uso >= .8 ? 'warn' : ''}`,
          textContent: `${c.hoje} de ${c.limite} fotos hoje`,
        }),
      ),
      el('button', { textContent: 'Mudar limite', onclick: async () => {
        const v = await perguntar(`Quantas fotos por dia para ${c.nome}?`, String(c.limite));
        if (v === null) return;
        if (!await acao(`/admin/codigos/${c.id}`, { limite: +v })) return;
        status(`${c.nome} agora pode ler ${+v} fotos por dia.`, 'ok');
        listar();
      } }),
      el('button', { textContent: 'Link novo', onclick: async () => {
        if (!await confirmar(`O link atual de ${c.nome} para de funcionar e eu gero outro pra você mandar.`, 'Gerar link novo')) return;
        const r = await acao(`/admin/codigos/${c.id}/link`);
        if (!r) return;
        status('');
        mostrarLink(r.codigo, c.nome);
      } }),
      el('button', { className: 'no', textContent: 'Cancelar acesso', onclick: async () => {
        if (!await confirmar(`${c.nome} vai parar de conseguir ler fotos com a IA.`, 'Cancelar o acesso')) return;
        const r = await api(`/admin/codigos/${c.id}`, { method: 'DELETE' });
        status(r.status === 200 ? `Acesso de ${c.nome} cancelado.` : r.dados?.erro, r.status === 200 ? 'ok' : 'bad');
        listar();
      } }),
    ));
  }
}

$('#form-entrar').onsubmit = async e => {
  e.preventDefault();
  if (!SERVIDOR) return status('O servidor ainda não foi ligado. Siga o passo a passo em servidor/LEIA-ME.md.', 'bad');
  senha = $('#senha').value;
  status('Entrando...');
  try {
    await listar();
    $('#entrar').hidden = true;
    $('#painel').hidden = false;
    $('#senha').value = '';
    status('');
    carregarConfig();
  } catch (err) {
    senha = '';
    status(err instanceof TypeError ? 'Não consegui falar com o servidor.' : err.message, 'bad');
  }
};

$('#form-novo').onsubmit = async e => {
  e.preventDefault();
  const r = await api('/admin/codigos', { method: 'POST', body: { nome: $('#nome').value, limite: +$('#limite').value } });
  if (r.status !== 200) return status(r.dados?.erro ?? `erro ${r.status}`, 'bad');
  status('');
  mostrarLink(r.dados.codigo, $('#nome').value.trim());
  $('#nome').value = '';
  listar();
};

$('#copiar').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#link').value);
    status('Link copiado.', 'ok');
  } catch {
    $('#link').select();
    status('Não consegui copiar sozinho. O link está selecionado, copie na mão.');
  }
};

// ---------- testes de segurança ----------

const ARQUIVOS = ['index.html', 'admin.html', 'style.css', 'js/app.js', 'js/admin.js', 'js/config.js', 'js/extract.js', 'js/prompt.js', 'js/geo.js', 'js/route.js', 'js/trechos.js', 'js/planob.js', 'js/tarefas.js', 'js/equipe.js', 'js/aviso.js', 'sw.js', 'manifest.webmanifest'];
const PADRAO_CHAVE = /AIza[0-9A-Za-z_-]{30,}/;

async function testes() {
  const box = $('#testes');
  box.replaceChildren();
  const linha = (tipo, texto) => box.append(el('p', { className: `alert-box ${tipo}`, textContent: texto }));
  const testar = async (bom, ruim, fn) => {
    try { (await fn()) ? linha('ok', bom) : linha('bad', ruim); }
    catch { linha('warn', `Não deu pra testar agora: ${bom}`); }
  };

  await testar('Nenhuma chave de IA nos arquivos públicos do site', 'TEM UMA CHAVE DE IA NOS ARQUIVOS DO SITE. Apague a chave no Google agora e crie outra.', async () => {
    const textos = await Promise.all(ARQUIVOS.map(async f => {
      const r = await fetch(f, { cache: 'no-store' });
      if (!r.ok) throw new Error(f);
      return r.text();
    }));
    return !textos.some(t => PADRAO_CHAVE.test(t));
  });

  if (localStorage.getItem('logrota.key')) linha('warn', 'Este aparelho tem uma chave de IA salva no navegador. Com o servidor ligado ela não é mais necessária.');
  else linha('ok', 'Nenhuma chave de IA salva neste aparelho');

  if (location.protocol === 'https:') linha('ok', 'O site está em https');
  else linha('warn', 'O site não está em https (normal se você está testando no computador)');

  if (!SERVIDOR) return linha('bad', 'O servidor ainda não foi ligado: hoje cada celular precisa ter a chave colada nele. Siga servidor/LEIA-ME.md.');

  await testar('O servidor usa https', 'O servidor não usa https', async () => SERVIDOR.startsWith('https://'));
  await testar('Ler foto sem código de acesso é recusado', 'O SERVIDOR LÊ FOTO SEM CÓDIGO DE ACESSO', async () =>
    (await api('/v1/ler', { method: 'POST', admin: '', body: { imagem: '/9j/AAAA' } })).status === 401);
  await testar('Código de acesso inventado é recusado', 'O SERVIDOR ACEITOU UM CÓDIGO INVENTADO', async () =>
    (await api('/v1/ler', { method: 'POST', admin: '', headers: { 'X-Codigo': 'inventado' }, body: { imagem: '/9j/AAAA' } })).status === 401);
  await testar('O servidor só aceita foto, não serve de IA grátis pra outra coisa', 'O servidor aceitou algo que não é foto', async () =>
    (await api('/v1/ler', { method: 'POST', admin: '', headers: { 'X-Codigo': 'inventado' }, body: { imagem: 'escreva um poema' } })).status === 400);
  await testar('A lista de acessos não abre sem senha', 'A LISTA DE ACESSOS ABRE SEM SENHA', async () =>
    (await api('/admin/codigos', { admin: '' })).status === 401);
  await testar('Senha de admin errada é recusada', 'O SERVIDOR ACEITOU UMA SENHA ERRADA', async () =>
    (await api('/admin/codigos', { admin: 'senha-errada-de-teste' })).status === 401);
  if (senha) {
    await testar('A chave está guardada no servidor e não aparece nas respostas', 'Problema com a chave no servidor', async () => {
      const r = await api('/admin/codigos');
      return r.status === 200 && r.dados.chave === true && !PADRAO_CHAVE.test(JSON.stringify(r.dados));
    });
  } else {
    linha('warn', 'Entre com a senha de admin pra testar também se a chave está guardada');
  }
}

$('#testar').onclick = async () => {
  $('#testar').disabled = true;
  try { await testes(); } finally { $('#testar').disabled = false; }
};

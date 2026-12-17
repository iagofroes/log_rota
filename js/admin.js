// Painel de admin: cria e cancela códigos de acesso e roda os testes de segurança.
// A senha fica só na memória desta aba. Quem valida é sempre o servidor.
import { SERVIDOR } from './config.js';
import { confirmar } from './aviso.js';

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
  // O código vai depois do #: essa parte do endereço não é enviada a servidor nenhum ao abrir o link.
  $('#link').value = new URL(`./#codigo=${r.dados.codigo}`, location.href).href;
  $('#novo').hidden = false;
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

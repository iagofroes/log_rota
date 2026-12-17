// Servidor do Rotaxé (Cloudflare Worker). Guarda a chave do Gemini e só lê etiquetas para quem tem código de acesso.
// Segredos: GEMINI_KEY e ADMIN_SENHA (wrangler secret put). Nenhum deles sai daqui em resposta nenhuma.
import { DurableObject } from 'cloudflare:workers';
import { geminiBody } from '../js/prompt.js';

const MAX_IMAGEM = 6 * 1024 * 1024;
const MAX_PACOTES = 3000;
const DIAS_TAREFA = 7;

const aleatorio = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');
const letra = i => (i >= 26 ? letra(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);

// Só entram no banco os campos conhecidos, com tamanho limitado.
function limpar(d) {
  const s = (v, max = 300) => String(v ?? '').slice(0, max);
  const n = v => Number.isFinite(v) ? v : null;
  const a = d?.addr ?? {};
  return {
    addr: { rua: s(a.rua), numero: s(a.numero, 30), bairro: s(a.bairro), cidade: s(a.cidade), uf: s(a.uf, 10), cep: s(a.cep, 12) },
    lat: n(d?.lat), lon: n(d?.lon), precision: s(d?.precision, 20), duvida: !!d?.duvida,
    trecho: d?.trecho == null ? null : s(d.trecho, 10),
    com: d?.com ? { id: s(d.com.id, 40), nome: s(d.com.nome, 60) } : null,
    nome: s(d?.nome), complemento: s(d?.complemento, 500), recebedor: s(d?.recebedor),
    rastreio: s(d?.rastreio, 60), outros: (Array.isArray(d?.outros) ? d.outros : []).slice(0, 10).map(x => s(x, 60)),
    status: ['pendente', 'entregue', 'nao'].includes(d?.status) ? d.status : 'pendente',
    motivo: s(d?.motivo), anterior: s(d?.anterior), por: s(d?.por, 60),
  };
}

const hash = async texto => {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
};
// Compara os hashes, para o tempo de resposta não revelar quanto da senha está certo.
async function igual(a, b) {
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return dif === 0;
}
const novoCodigo = () => aleatorio(18);

// Faz um pedido mínimo à IA para o admin saber se ela está respondendo. Só devolve a categoria do problema.
async function testarIA(env, chave) {
  if (!chave) return 'sem-chave';
  const base = env.GEMINI_URL || 'https://generativelanguage.googleapis.com';
  try {
    const r = await fetch(`${base}/v1beta/models/${env.MODELO}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'Responda só: ok' }] }] }),
      signal: AbortSignal.timeout(10000),
    });
    if (r.ok) return 'ok';
    if (r.status === 429) return 'ocupada';
    if (r.status === 404) return 'modelo';
    return r.status >= 500 ? 'fora' : 'chave';
  } catch {
    return 'fora';
  }
}

const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia' }).format(new Date());

export class Dados extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS codigos (id INTEGER PRIMARY KEY, nome TEXT, hash TEXT UNIQUE, limite INTEGER);
      CREATE TABLE IF NOT EXISTS uso (dia TEXT, id INTEGER, n INTEGER, PRIMARY KEY (dia, id));
      CREATE TABLE IF NOT EXISTS tarefas (id TEXT PRIMARY KEY, nome TEXT, rev INTEGER, visto INTEGER);
      CREATE TABLE IF NOT EXISTS pacotes (tarefa TEXT, id TEXT, dados TEXT, apagado INTEGER, PRIMARY KEY (tarefa, id));
      CREATE TABLE IF NOT EXISTS config (nome TEXT PRIMARY KEY, valor TEXT);
      CREATE TABLE IF NOT EXISTS ruas (tarefa TEXT, chave TEXT, letra TEXT, PRIMARY KEY (tarefa, chave));
      DROP TABLE IF EXISTS ceps;
      CREATE TABLE IF NOT EXISTS ceps_v2 (cep TEXT PRIMARY KEY, rua TEXT, bairro TEXT, cidade TEXT, uf TEXT);`);
  }
  // Ruas conferidas por alguém, para todos os celulares. Só CEP e nome do lugar: nada de cliente nem número de casa.
  ceps(novos) {
    const s = (v, max) => String(v ?? '').trim().slice(0, max);
    let total = this.sql.exec('SELECT COUNT(*) AS n FROM ceps_v2').one().n;
    for (const c of novos.slice(0, 500)) {
      const cep = String(c?.cep ?? ''), rua = s(c?.rua, 120);
      if (!/^4[0-8]\d{6}$/.test(cep) || !rua) continue;
      if (!this.sql.exec('SELECT 1 FROM ceps_v2 WHERE cep = ?', cep).toArray().length && total++ >= 20000) continue;
      this.sql.exec('INSERT INTO ceps_v2 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO UPDATE SET rua = ?2, bairro = ?3, cidade = ?4, uf = ?5',
        cep, rua, s(c.bairro, 120), s(c.cidade, 120), s(c.uf, 2));
    }
    return this.sql.exec('SELECT cep, rua, bairro, cidade, uf FROM ceps_v2').toArray();
  }
  // O que o admin mudou pelo painel. O que não está aqui vem do Cloudflare (wrangler.toml e secrets).
  config() {
    return Object.fromEntries(this.sql.exec('SELECT nome, valor FROM config').toArray().map(r => [r.nome, r.valor]));
  }
  configurar(nome, valor) {
    if (valor === null) this.sql.exec('DELETE FROM config WHERE nome = ?', nome);
    else this.sql.exec('INSERT INTO config VALUES (?1, ?2) ON CONFLICT DO UPDATE SET valor = ?2', nome, valor);
  }
  usadas(dia) {
    return this.sql.exec('SELECT COALESCE(SUM(n), 0) AS t FROM uso WHERE dia = ?', dia).one().t;
  }
  conhece(h) {
    return this.sql.exec('SELECT 1 FROM codigos WHERE hash = ?', h).toArray().length > 0;
  }
  // Tarefas paradas há mais de DIAS_TAREFA são apagadas: têm nome e endereço de clientes.
  faxina() {
    const corte = Date.now() - DIAS_TAREFA * 864e5;
    for (const { id } of this.sql.exec('SELECT id FROM tarefas WHERE visto < ?', corte).toArray()) {
      for (const tabela of ['pacotes', 'ruas']) this.sql.exec(`DELETE FROM ${tabela} WHERE tarefa = ?`, id);
      this.sql.exec('DELETE FROM tarefas WHERE id = ?', id);
    }
  }
  novaTarefa(id, nome) {
    this.faxina();
    this.sql.exec('INSERT INTO tarefas VALUES (?, ?, 0, ?)', id, nome, Date.now());
  }
  sincronizar(id, rev, mudancas, ruas) {
    this.faxina();
    const t = this.sql.exec('SELECT nome, rev, visto FROM tarefas WHERE id = ?', id).toArray()[0];
    if (!t) return null;
    let novo = t.rev;
    let total = this.sql.exec('SELECT COUNT(*) AS n FROM pacotes WHERE tarefa = ?', id).one().n;
    for (const m of mudancas) {
      const pid = String(m?.id ?? '').slice(0, 40);
      if (!pid) continue;
      const antigo = this.sql.exec('SELECT apagado FROM pacotes WHERE tarefa = ? AND id = ?', id, pid).toArray()[0];
      if (antigo?.apagado || (!antigo && (m.apagado || total >= MAX_PACOTES))) continue;
      if (!antigo) total++;
      this.sql.exec('INSERT INTO pacotes VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO UPDATE SET dados = ?3, apagado = ?4',
        id, pid, m.apagado ? '' : JSON.stringify(limpar(m.dados)), m.apagado ? 1 : 0);
      novo++;
    }
    const letras = Object.fromEntries(this.sql.exec('SELECT chave, letra FROM ruas WHERE tarefa = ? ORDER BY rowid', id).toArray().map(r => [r.chave, r.letra]));
    for (const [chave, pedida] of Object.entries(ruas).slice(0, 500)) {
      if (letras[chave] || chave.length > 300) continue;
      const usadas = new Set(Object.values(letras));
      let l = /^[A-Z]{1,3}$/.test(pedida) && !usadas.has(pedida) ? pedida : null;
      for (let i = 0; !l; i++) if (!usadas.has(letra(i))) l = letra(i);
      this.sql.exec('INSERT INTO ruas VALUES (?, ?, ?)', id, chave, l);
      letras[chave] = l;
      novo++;
    }
    // Só grava o "visto" de hora em hora, para a consulta periódica não virar escrita.
    if (novo !== t.rev || Date.now() - t.visto > 36e5) this.sql.exec('UPDATE tarefas SET rev = ?, visto = ? WHERE id = ?', novo, Date.now(), id);
    if (rev === novo) return { igual: true, rev: novo, nome: t.nome, ruas: letras };
    const pacotes = this.sql.exec('SELECT id, dados, apagado FROM pacotes WHERE tarefa = ?', id).toArray()
      .map(p => p.apagado ? { id: p.id, apagado: true } : { id: p.id, dados: JSON.parse(p.dados) });
    return { rev: novo, nome: t.nome, ruas: letras, pacotes };
  }
  // Confere o código e já reserva uma leitura do dia.
  usar(h, dia, geral) {
    const c = this.sql.exec('SELECT id, limite FROM codigos WHERE hash = ?', h).toArray()[0];
    if (!c) return 'invalido';
    const n = this.sql.exec('SELECT n FROM uso WHERE dia = ? AND id = ?', dia, c.id).toArray()[0]?.n ?? 0;
    if (n >= c.limite) return 'limite';
    if (this.sql.exec('SELECT COALESCE(SUM(n), 0) AS t FROM uso WHERE dia = ?', dia).one().t >= geral) return 'geral';
    this.sql.exec('INSERT INTO uso VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1', dia, c.id);
    return 'ok';
  }
  listar(dia) {
    return this.sql.exec(`SELECT c.id, c.nome, c.limite, COALESCE(u.n, 0) AS hoje FROM codigos c
      LEFT JOIN uso u ON u.id = c.id AND u.dia = ? ORDER BY c.id`, dia).toArray();
  }
  criar(nome, h, limite) {
    this.sql.exec('INSERT INTO codigos (nome, hash, limite) VALUES (?, ?, ?)', nome, h, limite);
  }
  apagar(id) {
    this.sql.exec('DELETE FROM codigos WHERE id = ?', id);
  }
  mudarLimite(id, limite) {
    return this.sql.exec('UPDATE codigos SET limite = ? WHERE id = ? RETURNING id', limite, id).toArray().length > 0;
  }
  trocar(id, h) {
    return this.sql.exec('UPDATE codigos SET hash = ? WHERE id = ? RETURNING id', h, id).toArray().length > 0;
  }
}

export default {
  async fetch(req, env) {
    const origem = req.headers.get('Origin') ?? '';
    const permitida = env.ORIGENS.split(',').map(s => s.trim()).includes(origem);
    const cabecalhos = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
      ...(permitida && {
        'Access-Control-Allow-Origin': origem,
        'Access-Control-Allow-Headers': 'Content-Type, X-Codigo, X-Admin',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE',
      }),
    };
    const json = (dados, status = 200) => Response.json(dados, { status, headers: cabecalhos });
    const erro = (status, msg) => json({ erro: msg }, status);

    if (origem && !permitida) return erro(403, 'site não autorizado');
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cabecalhos });

    const { pathname } = new URL(req.url);
    const dados = env.DADOS.get(env.DADOS.idFromName('rotaxe'));

    if (pathname === '/v1/ler' && req.method === 'POST') {
      const codigo = req.headers.get('X-Codigo');
      if (!codigo) return erro(401, 'falta o código de acesso');
      if (+(req.headers.get('Content-Length') ?? 0) > MAX_IMAGEM) return erro(413, 'foto grande demais');
      const corpo = await req.json().catch(() => null);
      const img = corpo?.imagem;
      // Só aceita uma foto JPEG. O texto enviado à IA é sempre o nosso, então o servidor não serve para outra coisa.
      if (typeof img !== 'string' || img.length > MAX_IMAGEM || !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(img)) return erro(400, 'envie uma foto JPEG');
      const cfg = await dados.config();
      const chave = cfg.chave || env.GEMINI_KEY;
      if (!chave) return erro(500, 'a chave da IA não foi cadastrada no servidor');

      const r = await dados.usar(await hash(codigo), hoje(), +cfg.limite || +env.LIMITE_GERAL || 1500);
      if (r === 'invalido') return erro(401, 'código de acesso inválido');
      if (r === 'limite') return erro(403, 'você chegou no limite de fotos de hoje');
      if (r === 'geral') return erro(403, 'o app chegou no limite de fotos de hoje');

      const base = env.GEMINI_URL || 'https://generativelanguage.googleapis.com';
      let resp;
      try {
        resp = await fetch(`${base}/v1beta/models/${env.MODELO}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave },
          body: geminiBody(img, corpo.tipo === 'lista' ? 'lista' : 'etiqueta'),
        });
      } catch {
        return erro(503, 'a IA não respondeu');
      }
      // A resposta de erro do Google nunca é repassada: pode citar a chave ou a conta.
      if (!resp.ok) return resp.status === 429 ? erro(429, 'a IA está ocupada') : erro(resp.status >= 500 ? 503 : 502, 'a IA recusou o pedido');
      const out = await resp.json().catch(() => null);
      const text = out?.candidates?.[0]?.content?.parts?.find(p => p.text)?.text;
      if (!text) return erro(502, 'a IA não devolveu resposta');
      return json({ candidates: [{ content: { parts: [{ text }] } }] });
    }

    // Tarefas compartilhadas: precisa de um código de acesso válido e do id da tarefa, que só está no link.
    const tarefa = pathname.match(/^\/v1\/tarefas(?:\/([a-f0-9]{32}))?$/);
    if (tarefa && req.method === 'POST') {
      const codigo = req.headers.get('X-Codigo');
      if (!codigo) return erro(401, 'falta o código de acesso');
      if (!(await dados.conhece(await hash(codigo)))) return erro(401, 'código de acesso inválido');
      const texto = await req.text();
      if (texto.length > 4 * 1024 * 1024) return erro(413, 'tarefa grande demais');
      let corpo = null;
      try { corpo = JSON.parse(texto); } catch {}
      if (!corpo || typeof corpo !== 'object') return erro(400, 'pedido inválido');
      if (!tarefa[1]) {
        const id = aleatorio(16);
        await dados.novaTarefa(id, String(corpo.nome ?? '').trim().slice(0, 60) || 'Tarefa');
        return json({ id });
      }
      const mudancas = Array.isArray(corpo.mudancas) ? corpo.mudancas.slice(0, MAX_PACOTES) : [];
      const ruas = corpo.ruas && typeof corpo.ruas === 'object' ? corpo.ruas : {};
      const r = await dados.sincronizar(tarefa[1], corpo.rev, mudancas, ruas);
      return r ? json(r) : erro(404, 'essa tarefa não existe mais');
    }

    if (pathname === '/v2/ceps' && req.method === 'POST') {
      const codigo = req.headers.get('X-Codigo');
      if (!codigo) return erro(401, 'falta o código de acesso');
      if (!(await dados.conhece(await hash(codigo)))) return erro(401, 'código de acesso inválido');
      const texto = await req.text();
      if (texto.length > 256 * 1024) return erro(413, 'pedido grande demais');
      let novos = null;
      try { novos = JSON.parse(texto)?.novos; } catch {}
      if (!Array.isArray(novos)) return erro(400, 'pedido inválido');
      return json({ ceps: await dados.ceps(novos) });
    }

    if (pathname.startsWith('/admin/')) {
      if (!env.ADMIN_SENHA || env.ADMIN_SENHA.length < 12) return erro(500, 'cadastre ADMIN_SENHA com 12 caracteres ou mais');
      if (!(await igual(req.headers.get('X-Admin') ?? '', env.ADMIN_SENHA))) {
        await new Promise(ok => setTimeout(ok, 800));
        return erro(401, 'senha incorreta');
      }
      if (pathname === '/admin/codigos' && req.method === 'GET') {
        return json({ codigos: await dados.listar(hoje()), chave: !!((await dados.config()).chave || env.GEMINI_KEY), modelo: env.MODELO });
      }
      if (pathname === '/admin/config' && req.method === 'GET') {
        const cfg = await dados.config();
        // Da chave só sai de onde ela vem, nunca o valor.
        return json({ limite: +cfg.limite || +env.LIMITE_GERAL || 1500, hoje: await dados.usadas(hoje()), chave: cfg.chave ? 'painel' : env.GEMINI_KEY ? 'cloudflare' : 'nenhuma' });
      }
      if (pathname === '/admin/config' && req.method === 'POST') {
        const corpo = await req.json().catch(() => null);
        if (corpo && 'limite' in corpo) {
          const limite = Math.trunc(corpo.limite);
          if (!(limite >= 1 && limite <= 100000)) return erro(400, 'informe um limite entre 1 e 100000');
          await dados.configurar('limite', String(limite));
          return json({ ok: true });
        }
        if (corpo && 'chave' in corpo) {
          if (corpo.chave === null) {
            await dados.configurar('chave', null);
            return json({ ok: true });
          }
          const nova = String(corpo.chave).trim();
          if (!/^[\w.-]{20,300}$/.test(nova)) return erro(400, 'isso não parece uma chave do Gemini');
          // Só troca se a chave nova funciona: uma colada errada não derruba a leitura de todo mundo.
          const teste = await testarIA(env, nova);
          if (teste === 'chave' || teste === 'modelo') return erro(400, 'o Google recusou essa chave. Nada foi alterado');
          if (teste === 'fora') return erro(503, 'não consegui testar a chave agora. Nada foi alterado, tente de novo');
          await dados.configurar('chave', nova);
          return json({ ok: true });
        }
        return erro(400, 'pedido inválido');
      }
      if (pathname === '/admin/codigos' && req.method === 'POST') {
        const corpo = await req.json().catch(() => null);
        const nome = String(corpo?.nome ?? '').trim().slice(0, 60);
        const limite = Math.trunc(corpo?.limite);
        if (!nome || !(limite >= 1 && limite <= 5000)) return erro(400, 'informe o nome e um limite entre 1 e 5000');
        const codigo = novoCodigo();
        await dados.criar(nome, await hash(codigo), limite);
        // O código só aparece nesta resposta. No banco fica o hash.
        return json({ codigo });
      }
      if (pathname === '/admin/ia' && req.method === 'GET') return json({ ia: await testarIA(env, (await dados.config()).chave || env.GEMINI_KEY) });
      const m = pathname.match(/^\/admin\/codigos\/(\d+)(\/link)?$/);
      if (m && !m[2] && req.method === 'DELETE') {
        await dados.apagar(+m[1]);
        return json({ ok: true });
      }
      if (m && !m[2] && req.method === 'POST') {
        const limite = Math.trunc((await req.json().catch(() => null))?.limite);
        if (!(limite >= 1 && limite <= 5000)) return erro(400, 'informe um limite entre 1 e 5000');
        return (await dados.mudarLimite(+m[1], limite)) ? json({ ok: true }) : erro(404, 'esse acesso não existe mais');
      }
      if (m && m[2] && req.method === 'POST') {
        const codigo = novoCodigo();
        return (await dados.trocar(+m[1], await hash(codigo))) ? json({ codigo }) : erro(404, 'esse acesso não existe mais');
      }
    }
    return erro(404, 'não encontrado');
  },
};

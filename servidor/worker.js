// Servidor do Rotaxé (Cloudflare Worker). Guarda a chave do Gemini e só lê etiquetas para quem tem código de acesso.
// Segredos: GEMINI_KEY e ADMIN_SENHA (wrangler secret put). Nenhum deles sai daqui em resposta nenhuma.
import { DurableObject } from 'cloudflare:workers';
import { geminiBody } from '../js/prompt.js';

const MAX_IMAGEM = 6 * 1024 * 1024;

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
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia' }).format(new Date());

export class Dados extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS codigos (id INTEGER PRIMARY KEY, nome TEXT, hash TEXT UNIQUE, limite INTEGER);
      CREATE TABLE IF NOT EXISTS uso (dia TEXT, id INTEGER, n INTEGER, PRIMARY KEY (dia, id));`);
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
      if (!env.GEMINI_KEY) return erro(500, 'a chave da IA não foi cadastrada no servidor');

      const r = await dados.usar(await hash(codigo), hoje(), +env.LIMITE_GERAL || 1500);
      if (r === 'invalido') return erro(401, 'código de acesso inválido');
      if (r === 'limite') return erro(403, 'você chegou no limite de fotos de hoje');
      if (r === 'geral') return erro(403, 'o app chegou no limite de fotos de hoje');

      const base = env.GEMINI_URL || 'https://generativelanguage.googleapis.com';
      let resp;
      try {
        resp = await fetch(`${base}/v1beta/models/${env.MODELO}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
          body: geminiBody(img),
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

    if (pathname.startsWith('/admin/')) {
      if (!env.ADMIN_SENHA || env.ADMIN_SENHA.length < 12) return erro(500, 'cadastre ADMIN_SENHA com 12 caracteres ou mais');
      if (!(await igual(req.headers.get('X-Admin') ?? '', env.ADMIN_SENHA))) {
        await new Promise(ok => setTimeout(ok, 800));
        return erro(401, 'senha incorreta');
      }
      if (pathname === '/admin/codigos' && req.method === 'GET') {
        return json({ codigos: await dados.listar(hoje()), chave: !!env.GEMINI_KEY, modelo: env.MODELO });
      }
      if (pathname === '/admin/codigos' && req.method === 'POST') {
        const corpo = await req.json().catch(() => null);
        const nome = String(corpo?.nome ?? '').trim().slice(0, 60);
        const limite = Math.trunc(corpo?.limite);
        if (!nome || !(limite >= 1 && limite <= 5000)) return erro(400, 'informe o nome e um limite entre 1 e 5000');
        const codigo = [...crypto.getRandomValues(new Uint8Array(18))].map(x => x.toString(16).padStart(2, '0')).join('');
        await dados.criar(nome, await hash(codigo), limite);
        // O código só aparece nesta resposta. No banco fica o hash.
        return json({ codigo });
      }
      const m = pathname.match(/^\/admin\/codigos\/(\d+)$/);
      if (m && req.method === 'DELETE') {
        await dados.apagar(+m[1]);
        return json({ ok: true });
      }
    }
    return erro(404, 'não encontrado');
  },
};

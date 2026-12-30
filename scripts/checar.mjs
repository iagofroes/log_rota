// Checagens rápidas do projeto: node scripts/checar.mjs
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const erros = [];

// Todo arquivo listado no server.mjs precisa existir, e todo js/*.js precisa estar listado.
const servidor = readFileSync('server.mjs', 'utf8');
const listados = [...servidor.matchAll(/\[\s*'([^']+)'\s*,\s*'[^']+'\s*\]/g)].map(m => m[1]);
for (const f of listados) if (!existsSync(f)) erros.push(`server.mjs aponta para ${f}, que não existe`);
for (const f of readdirSync('js').filter(f => f.endsWith('.js'))) {
  if (!listados.includes(`js/${f}`)) erros.push(`js/${f} não está no server.mjs`);
}

if (erros.length) {
  console.error(erros.join('\n'));
  process.exit(1);
}
console.log(`ok: ${listados.length} arquivos do server.mjs conferidos`);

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

// Todo src e href local dos HTML precisa apontar para um arquivo que existe.
for (const html of ['index.html', 'admin.html']) {
  const texto = readFileSync(html, 'utf8');
  for (const [, ref] of texto.matchAll(/(?:src|href)="([^"#?:]+)"/g)) {
    if (ref.endsWith('/')) continue;
    if (!existsSync(ref)) erros.push(`${html} aponta para ${ref}, que não existe`);
  }
}

// Os ícones do manifest precisam existir, senão o celular instala o app sem ícone.
const manifest = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
for (const { src } of manifest.icons ?? []) {
  if (!existsSync(src)) erros.push(`manifest.webmanifest aponta para ${src}, que não existe`);
}

if (erros.length) {
  console.error(erros.join('\n'));
  process.exit(1);
}
console.log(`ok: ${listados.length} arquivos do server.mjs e as referências dos HTML conferidos`);

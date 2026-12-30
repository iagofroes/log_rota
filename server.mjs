// Servidor local só para testar: node server.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

const port = process.env.PORT || 5173;
const files = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/js/app.js': ['js/app.js', 'text/javascript'],
  '/js/extract.js': ['js/extract.js', 'text/javascript'],
  '/js/geo.js': ['js/geo.js', 'text/javascript'],
  '/js/route.js': ['js/route.js', 'text/javascript'],
  '/js/trechos.js': ['js/trechos.js', 'text/javascript'],
  '/js/planob.js': ['js/planob.js', 'text/javascript'],
  '/js/prompt.js': ['js/prompt.js', 'text/javascript'],
  '/js/tarefas.js': ['js/tarefas.js', 'text/javascript'],
  '/js/equipe.js': ['js/equipe.js', 'text/javascript'],
  '/js/aviso.js': ['js/aviso.js', 'text/javascript'],
  '/sw.js': ['sw.js', 'text/javascript'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icons/192.png': ['icons/192.png', 'image/png'],
  '/icons/512.png': ['icons/512.png', 'image/png'],
  '/js/config.js': ['js/config.js', 'text/javascript'],
  '/js/admin.js': ['js/admin.js', 'text/javascript'],
  '/admin.html': ['admin.html', 'text/html'],
};

createServer(async (req, res) => {
  const hit = files[new URL(req.url, 'http://x').pathname];
  if (!hit) return res.writeHead(404).end('not found');
  let corpo;
  try {
    corpo = await readFile(new URL(hit[0], import.meta.url));
  } catch (erro) {
    console.error(`Não consegui ler ${hit[0]}: ${erro.message}`);
    return res.writeHead(500).end('erro ao ler o arquivo');
  }
  const tipo = hit[1].startsWith('image/') ? hit[1] : `${hit[1]}; charset=utf-8`;
  res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': 'no-store' });
  res.end(corpo);
}).listen(port, () => {
  console.log(`No computador: http://localhost:${port}`);
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === 'IPv4' && !i.internal) console.log(`No celular (mesmo wifi): http://${i.address}:${port}`);
    }
  }
});

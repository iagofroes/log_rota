// Endereço do servidor que guarda a chave da IA (veja servidor/LEIA-ME.md).
// Vazio: cada aparelho usa a chave colada em Config.
// NUNCA coloque a chave da IA aqui: este arquivo é público.
// No computador (localhost), o app usa o servidor local do "npx wrangler dev".
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
export const SERVIDOR = LOCAL ? 'http://localhost:8787' : 'https://rotaxe.iago2001.workers.dev';

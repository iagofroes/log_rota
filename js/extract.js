// Lê a etiqueta com o Gemini (visão) e devolve o endereço do destinatário.
// Com SERVIDOR configurado, a foto vai para o nosso servidor, que guarda a chave. Sem ele, vai direto com a chave do aparelho.
import { geminiBody } from './prompt.js';
import { SERVIDOR } from './config.js';

async function toJpegBase64(file, maxSide = 1600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function request(jpeg, tipo, { key, model, codigo }) {
  if (SERVIDOR) {
    return [`${SERVIDOR}/v1/ler`, { 'Content-Type': 'application/json', 'X-Codigo': codigo }, JSON.stringify({ imagem: jpeg, tipo })];
  }
  return [
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    geminiBody(jpeg, tipo),
  ];
}

// tipo: 'etiqueta' devolve um pacote; 'lista' devolve { pacotes: [...] }, lidos de um print.
export async function readLabel(file, cfg, tipo = 'etiqueta') {
  const [url, headers, body] = request(await toJpegBase64(file, tipo === 'lista' ? 2400 : 1600), tipo, cfg);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(60000) });
    if (res.ok) {
      const json = await res.json();
      const text = json.candidates?.[0]?.content?.parts?.find(p => p.text)?.text;
      if (!text) throw new Error('A IA não devolveu resposta para essa foto.');
      return JSON.parse(text);
    }
    if ((res.status === 429 || res.status === 503) && attempt < 2) {
      await sleep(5000 * (attempt + 1));
      continue;
    }
    const err = await res.json().catch(() => null);
    const message = SERVIDOR ? err?.erro ?? `servidor (${res.status})` : `Gemini (${res.status}): ${err?.error?.message ?? res.statusText}`;
    throw Object.assign(new Error(message), { status: res.status });
  }
}

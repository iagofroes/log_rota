// Lê a etiqueta com o Gemini (visão) e devolve o endereço do destinatário.

const PROMPT = `Esta é a foto da etiqueta de um pacote de entrega no Brasil (J&T, Mercado Livre, TikTok, Shein, Shopee etc.).
Extraia SOMENTE os dados do DESTINATÁRIO. Ignore remetente, endereço de devolução e nota fiscal.
Regras:
- "rua": só o logradouro, sem o número. Ex.: "Estrada do Matadouro".
- "numero": o número da casa. Se não existir, "".
- "nome": só o nome do destinatário, sem códigos entre parênteses.
- "complemento": casa, andar, bloco, caminho, ponto de referência. Não inclua aqui quem pode receber.
- "recebedor": nome de quem está autorizado a receber no lugar do destinatário, se a etiqueta disser. Ex.: em "Na minha ausência autorizo a entrega ser realizada para João Silva", é "João Silva".
- "codigos": lista com TODOS os números impressos junto a códigos de barras da etiqueta, cada um sem espaços.
- "cep": 8 dígitos, sem traço.
- "rastreio": o código do pacote na transportadora, só dígitos e letras, só se estiver legível. É o número impresso junto ao código de barras mais próximo dos dados do destinatário (na J&T costuma ter 15 dígitos e começar com 888 ou 999). Se a etiqueta tiver o "Envio" do Mercado Livre e também o código da J&T, use o da J&T. Nunca use a chave da nota fiscal (44 dígitos), o CNPJ nem o CEP.
- Nunca invente. Campo que não aparece fica "".
- "duvida": true se qualquer parte da rua, número ou CEP estiver borrada, amassada, cortada ou se você teve que deduzir.
- Se a foto não for de uma etiqueta com endereço, devolva tudo "" e "duvida" true.`;

const FIELDS = ['nome', 'rua', 'numero', 'complemento', 'recebedor', 'bairro', 'cidade', 'uf', 'cep', 'rastreio'];

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    ...Object.fromEntries(FIELDS.map(f => [f, { type: 'STRING' }])),
    codigos: { type: 'ARRAY', items: { type: 'STRING' } },
    duvida: { type: 'BOOLEAN' },
  },
  required: [...FIELDS, 'codigos', 'duvida'],
};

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

export async function readLabel(file, { key, model }) {
  const body = JSON.stringify({
    contents: [{
      parts: [
        { text: PROMPT },
        { inline_data: { mime_type: 'image/jpeg', data: await toJpegBase64(file) } },
      ],
    }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
  });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body,
      signal: AbortSignal.timeout(60000),
    });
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
    throw Object.assign(new Error(`Gemini (${res.status}): ${err?.error?.message ?? res.statusText}`), { status: res.status });
  }
}

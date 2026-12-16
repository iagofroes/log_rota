// Instruções de leitura da etiqueta. Usadas pelo app (chave no aparelho) e pelo servidor (chave protegida).

export const PROMPT = `Esta é a foto da etiqueta de um pacote de entrega no Brasil (J&T, Mercado Livre, TikTok, Shein, Shopee etc.).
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

export const SCHEMA = {
  type: 'OBJECT',
  properties: {
    ...Object.fromEntries(FIELDS.map(f => [f, { type: 'STRING' }])),
    codigos: { type: 'ARRAY', items: { type: 'STRING' } },
    duvida: { type: 'BOOLEAN' },
  },
  required: [...FIELDS, 'codigos', 'duvida'],
};

export function geminiBody(jpegBase64) {
  return JSON.stringify({
    contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: jpegBase64 } }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
  });
}

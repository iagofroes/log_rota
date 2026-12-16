# Rotaxé

App web, pensado para celular, que ajuda entregadores a organizar e roteirizar pacotes a partir da foto da etiqueta, sem digitar endereços.

**Acesse:** https://iagofroes.github.io/log_rota/

## Funcionalidades

- **Leitura da etiqueta por foto** com IA (Google Gemini): endereço, destinatário e código do pacote
- **Separação em sacolas por rua**, com divisão de ruas longas em trechos
- **Rota otimizada** a pé, de moto ou de carro, com abertura no Google Maps ou no Waze
- **Acompanhamento da entrega**: entregue, não entregue com motivo, nova tentativa e resumo do dia
- **Plano B sem IA**: leitura de código de barras, OCR no próprio aparelho e fila de fotos pendentes
- **Busca de pacote** pelo código ou pelo nome do destinatário

## Tecnologias

- HTML, CSS e JavaScript (módulos ES), sem framework e sem etapa de build
- [Leaflet](https://leafletjs.com/) e [OpenStreetMap](https://www.openstreetmap.org/) para o mapa
- [Nominatim](https://nominatim.org/) e [BrasilAPI](https://brasilapi.com.br/) para geocodificação
- [OSRM](https://project-osrm.org/) para o cálculo de rotas
- [Tesseract.js](https://tesseract.projectnaptha.com/) e [barcode-detector](https://github.com/Sec-ant/barcode-detector) para o plano B

## Rodando localmente

Requer Node.js.

```sh
git clone https://github.com/iagofroes/log_rota.git
cd log_rota
node server.mjs
```

Abra `http://localhost:5173`.

## Status

Em fase de testes.

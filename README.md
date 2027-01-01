# Rotaxé

[![Checagem](https://github.com/iagofroes/log_rota/actions/workflows/checagem.yml/badge.svg)](https://github.com/iagofroes/log_rota/actions/workflows/checagem.yml)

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

Requer Node.js 22 ou mais novo. Não há dependências para instalar.

```sh
git clone https://github.com/iagofroes/log_rota.git
cd log_rota
npm start
```

Abra `http://localhost:5173`. Para testar no celular, use o endereço que o terminal mostra, com o celular no mesmo wifi. Antes de abrir um pull request, rode `npm run check`.

No computador, o app chama o servidor local em `http://localhost:8787`. Para ler etiquetas no teste local, copie `servidor/.dev.vars.example` para `servidor/.dev.vars`, preencha a chave do Gemini e rode, num segundo terminal:

```sh
cd servidor
npx wrangler dev
```

## Estrutura do projeto

| Caminho | O que é |
|---|---|
| `index.html`, `style.css` | Tela principal do app |
| `admin.html`, `js/admin.js` | Tela de administração |
| `js/` | Módulos do app (leitura da etiqueta, geocodificação, rotas, trechos, plano B, equipe e tarefas) |
| `js/config.js` | Endereço do servidor da IA. Arquivo público: nunca coloque chave aqui |
| `sw.js`, `manifest.webmanifest`, `icons/` | Instalação no celular (PWA) e funcionamento offline |
| `server.mjs` | Servidor local só para testes |
| `servidor/` | Servidor na nuvem (Cloudflare Worker) que guarda a chave do Gemini |

## Servidor (Cloudflare Worker)

A chave do Gemini fica só no Worker, nunca no app. Os segredos são cadastrados com o Wrangler, e não entram no `wrangler.toml`:

```sh
cd servidor
npx wrangler secret put GEMINI_KEY
npx wrangler secret put ADMIN_SENHA
npx wrangler deploy
```
## Privacidade

- **Foto da etiqueta:** vai para o Gemini, pelo servidor do Rotaxé ou direto com a chave colada no aparelho.
- **Endereços:** vão para Nominatim, BrasilAPI e ViaCEP, para virar coordenadas.
- **Rota:** as coordenadas vão para o OSRM, para calcular o caminho.
- **Pacotes do dia:** ficam guardados no próprio celular.
- **Tarefas de equipe:** ficam no servidor e são apagadas depois de 7 dias paradas.

## Como contribuir

1. Crie um branch a partir do `main`: `git checkout -b minha-mudanca`.
2. Faça as mudanças, depois `git add`, `git commit` e `git push -u origin minha-mudanca`.
3. Abra um pull request para o `main` no GitHub.
4. Depois da revisão, o pull request é juntado no `main`.

## Documentação

- [Como contribuir](CONTRIBUTING.md)
- [Segurança](SECURITY.md)

## Status

Em fase de testes.

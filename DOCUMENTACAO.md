# Rotaxé: documentação técnica

Atualizado em 16/12/2026

## Visão geral

O Rotaxé é um app web que monta a rota de entregas a partir de fotos das etiquetas, sem o entregador digitar endereço. Está na fase de MVP: roda localmente, para teste.

- Lê o endereço do destinatário pela foto, usando o Google Gemini, e o código do pacote pelo código de barras
- Se a IA não estiver disponível, guarda a foto e permite ler sem IA (OCR no celular, código de barras e memória de CEPs)
- Localiza cada endereço no mapa (OpenStreetMap)
- Junta numa parada só os pacotes com mesma rua, número e CEP
- Calcula a ordem de entrega com menor tempo de deslocamento (OSRM)
- Separa os pacotes por rua em grupos (A, B, C...) e diz em qual grupo colocar cada pacote lido
- Mostra o código de cada pacote (4 últimos dígitos em destaque) e acha o pacote por código ou nome, dizendo em que sacola está
- Divide ruas longas em trechos (B1, B2, B3), do tamanho de uma sacola para levar a pé
- Calcula a rota a pé, de moto ou de carro
- Mostra uma parada por vez, com o número da casa e o nome de quem chamar em destaque, e link para o Google Maps (e o Waze, de moto ou carro)
- Registra cada pacote como entregue ou não entregue (com motivo) e fecha o dia com um resumo

## Como usar

É preciso ter Node.js (testado na versão 24), internet e uma chave da API do Gemini. Não há dependências para instalar nem etapa de build.

### Instalação

1. Gere a chave em [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
2. Na pasta do projeto, rode `node server.mjs`
3. Abra `http://localhost:5173` (para outra porta, defina a variável `PORT`)
4. No celular, na mesma rede wifi, abra o endereço que o terminal mostra em "No celular"
5. Toque em **Config**, cole a chave e salve. A chave é por aparelho e navegador

### Uso diário

O app tem três abas, na ordem do dia. Os botões mais usados ficam presos no rodapé: **Tirar foto** em Organizar, **Entregue** e **Não entregue** em Entregar. Com a rota gerada, o mapa e o seletor de modo ficam atrás do botão **Mapa e rota**. Depois de marcar um pacote, **Desfazer** aparece por 5 segundos.

**1. Organizar**

1. **Tirar foto** ou **Galeria** (aceita várias fotos de uma vez). **Digitar** adiciona um endereço à mão
2. A cada pacote lido aparece em que grupo colocá-lo, por exemplo "Coloque no grupo B". Cada rua é um grupo
3. Toque num grupo para ver os endereços dele e, se precisar, **Editar** ou remover um pacote
4. Depois de dividir, o botão **Começar entregas** leva para a aba Entregar. Antes disso: ajuste **Pacotes por sacola** (padrão 20) e toque em **Terminei de ler: dividir ruas longas**. O app diz quais grupos separar em mais de uma sacola
5. Dentro de um grupo dividido, **Mover para** troca um endereço de trecho. **Avenida movimentada** refaz os trechos daquela rua com um lado por vez (pares e ímpares)

**2. Entregar**

1. Escolha **A pé** (padrão), **Moto** ou **Carro**
2. Defina a saída com **Minha localização** (só em https ou localhost) ou **Marcar no mapa**
3. Toque em **Gerar melhor rota**. Se um pino estiver fora do lugar, arraste-o no mapa e gere de novo
4. O app diz qual sacola pegar e termina uma sacola antes de passar para a próxima. Na parada atual aparecem o número da casa e o nome de quem chamar
5. Para navegar, **Ir pra próxima casa** abre só a parada atual no Google Maps (ou no **Waze**, de moto ou carro). **Abrir a rota no Maps** abre as paradas que faltam na sacola, já em ordem, em partes de até 10
6. Marque cada pacote como **Entregue** ou **Não entregue** (pede o motivo). Resolvidos todos os pacotes da parada, o app passa para a próxima
7. **Pular por agora** manda a parada para o fim da fila; **Ir agora** traz outra parada para a frente

**3. Resumo**

1. Veja quantos foram entregues, quantos não foram (e por quê) e quantos faltam
2. Para uma segunda tentativa, marque os não entregues que quer levar de volta e toque em **Reorganizar e entregar de novo**. O app pega a localização, refaz a rota e abre a aba Entregar. "Cliente recusou" e "Área de risco" vêm desmarcados. O motivo anterior aparece junto do pacote. **Desfazer** devolve um entregue para a fila
3. **Copiar resumo para o WhatsApp** copia os totais e a lista dos não entregues
4. **Encerrar o dia** apaga os pacotes e os grupos, para começar a rota seguinte

**Achar um pacote**

O campo **Achar pacote**, no topo das três abas, busca por qualquer parte do código (bastam os 4 últimos dígitos) ou pelo nome, e mostra a sacola, o endereço e se já foi entregue. O código pode ser corrigido ou preenchido em **Editar**.

**Quando a IA não funciona**

A foto não se perde: fica em **fotos aguardando leitura**, na aba Organizar, mesmo fechando o app. Em cada foto há três opções:

- **Ler sem IA**: o celular lê o código de barras e tenta achar CEP, rua e número. Abre o formulário preenchido, com a foto em cima, para conferir e salvar. Na primeira vez precisa de internet para baixar o leitor
- **Tentar com IA**: tenta de novo na hora. Se a falha foi de sinal, limite ou servidor, o app também tenta sozinho a cada minuto e quando a internet volta
- **Descartar**: apaga a foto

No formulário, digitar o **CEP** preenche rua e bairro, e **Ler o código de barras com a câmera** preenche o código do pacote.

### Avisos na tela

| Aviso | Significado | O que fazer |
| --- | --- | --- |
| local exato | O mapa achou o número da casa | Nada |
| pino ajustado por você | O pino foi arrastado; Maps e Waze usam a coordenada | Nada |
| achei a rua, confira o pino | Achou a rua, sem o número | Arrastar o pino se precisar |
| aproximado pelo CEP, confira o pino | A posição veio do CEP | Arrastar o pino |
| só achei o bairro, arraste o pino | A rua não foi encontrada | Arrastar o pino ou editar |
| não achei, edite o endereço | Sem posição; a parada fica fora da rota | Editar o endereço |
| etiqueta difícil de ler, confira | A IA ficou em dúvida na leitura | Comparar com a etiqueta |

## Arquitetura

O app é HTML, CSS e JavaScript puro (módulos ES), sem framework e sem backend. O mapa é desenhado com Leaflet 1.9.4, carregado por CDN.

Tudo roda no navegador; só leitura, mapa e rota usam serviços externos:

```mermaid
flowchart TD
    A["1. Leitura da etiqueta<br>extract.js"] --> B["2. Localização no mapa<br>geo.js"]
    B --> C["3. Organização e entrega<br>app.js: grupos por rua, status de cada pacote, resumo"]
    C --> D["4. Roteirização<br>route.js"]
    A -.-> G["Google Gemini<br>modelo de visão, recebe a foto"]
    B -.-> N["Nominatim + BrasilAPI<br>busca por rua, CEP ou bairro"]
    D -.-> O["OSRM a pé ou de carro<br>tempos entre paradas e trajeto"]
```

| Arquivo | Responsabilidade |
| --- | --- |
| `index.html` | Estrutura da tela e janelas de configuração e edição |
| `style.css` | Visual, pensado primeiro para celular |
| `js/app.js` | Estado, abas, grupos por rua, fluxo de entrega, resumo e mapa |
| `js/extract.js` | Chamada ao Gemini e o prompt de leitura |
| `js/geo.js` | Geocodificação com as tentativas em cascata |
| `js/route.js` | Modos de deslocamento, matriz de tempos e algoritmo de ordenação |
| `js/trechos.js` | Divisão de uma rua em trechos (sacolas) |
| `js/planob.js` | Código de barras, OCR, memória de CEPs e fila de fotos |
| `server.mjs` | Servidor local de arquivos, só para teste |

## Detalhes técnicos

### Leitura da etiqueta

- A foto é reduzida para no máximo 1600 px e enviada em JPEG (qualidade 0,85).
- O modelo padrão é `gemini-3.5-flash-lite`, trocável em Config. A resposta é forçada em JSON por `responseSchema`, com temperatura 0.
- Campos extraídos: `nome`, `rua`, `numero`, `complemento`, `recebedor` (quem pode receber na ausência), `bairro`, `cidade`, `uf`, `cep`, `rastreio`, `codigos` (todos os códigos de barras) e `duvida`.
- O código do pacote é escolhido no app: entre os `codigos`, vale o da J&T (15 dígitos, começando com 888 ou 999). Os demais ficam guardados e também servem na busca. Se a foto é de um pacote já salvo com um dos outros códigos, o código é corrigido em vez de o pacote ser duplicado.
- O nome é exibido sem códigos entre parênteses, e a frase "autorizo a entrega ... para X" é separada do complemento e mostrada como "Se não estiver: entregar para X".
- O prompt manda ignorar remetente, devolução e nota fiscal, e não inventar campos.
- Erros 429 e 503 são repetidos até 2 vezes, com espera de 5 s e 10 s.

### Plano B (sem IA)

- **Código de barras**: `barcode-detector` 3.0.0 (ZXing em WebAssembly), carregado por CDN. Procura um código da J&T em Code 128 e QR (no QR do Mercado Livre ele vem dentro de um JSON). Roda em toda foto, inclusive quando a IA funciona, e tem prioridade sobre o código lido pela IA.
- **OCR**: Tesseract.js 5.1.1 em português, no próprio aparelho, carregado só quando usado. Só aceita CEP da Bahia escrito na mesma linha de "CEP" ou "Salvador", para não pegar o CEP do remetente. O resultado sempre passa pela tela de conferência.
- **Memória de CEPs**: CEP -> rua, bairro, cidade e UF, aprendida das leituras da IA sem dúvida e, com prioridade, do que a pessoa confere ou digita. CEP desconhecido é consultado no ViaCEP.
- **Fila de fotos**: IndexedDB (`logrota`, store `fotos`).
- Teste com as 6 etiquetas de exemplo em 16/12/2026: código da J&T lido em 6 de 6; CEP correto pelo OCR em 4 de 6.

### Localização no mapa

As buscas tentam do mais preciso para o menos preciso, parando na primeira que responde:

1. Nominatim estruturado: número + rua, cidade, UF
2. Nominatim em texto livre: rua, bairro, cidade, UF
3. BrasilAPI (`/api/cep/v2`): coordenadas do CEP
4. Nominatim: centro do bairro

Entre vários resultados de rua, ganha o que bate com os 5 primeiros dígitos do CEP e depois com o bairro. As chamadas ao Nominatim têm intervalo mínimo de 1,1 s, pela política do serviço público.

### Agrupamento e duplicados

- Pacotes viram uma parada só quando rua, número e CEP (ou bairro, se não houver CEP) são iguais, ignorando acentos, maiúsculas e pontuação.
- Sem número, o pacote não é agrupado.
- Um código de rastreio que já está na lista é recusado como repetido.

### Grupos por rua e status

- O grupo é definido por rua + bairro, ignorando acentos e maiúsculas e expandindo abreviações comuns (`R.`, `Av.`, `Estr.`, `Tv.`). Ruas de mesmo nome em bairros diferentes ficam em grupos diferentes.
- A letra é dada na primeira vez que a rua aparece e não muda até **Encerrar o dia**, porque os pacotes já foram separados fisicamente por ela. Pacote sem rua vai para o grupo `?`.
- O status é por pacote (`pendente`, `entregue` ou `nao`, este com `motivo`). Uma parada está pendente enquanto tiver algum pacote pendente.

### Trechos (sacolas)

- A divisão só roda quando a pessoa toca em **Terminei de ler**, porque depende do total de pacotes da rua.
- As casas são ordenadas por número e cortadas em partes com quantidades de pacotes parecidas, até o máximo configurado. Os pacotes de uma mesma parada não são separados.
- Caminho, beco, viela ou travessa citados no complemento (ex.: `Cam 05`) formam trecho próprio. Endereços sem número ficam no trecho `?` (ex.: `B?`).
- Pacote lido depois da divisão entra no trecho do número mais próximo; os trechos existentes não são refeitos. **Refazer a divisão** recalcula tudo, com confirmação.

### Roteirização

- O modo define o servidor: a pé usa `routing.openstreetmap.de/routed-foot`; moto e carro usam `router.project-osrm.org` (moto é calculada como carro).
- O otimizador decide primeiro a ordem dos trechos e depois a ordem das paradas dentro de cada um, então uma sacola sempre termina antes da próxima.
- O OSRM (`/table`) devolve a matriz de tempos entre a saída e todas as paradas pendentes. Se falhar, o app usa distância em linha reta.
- A ordem começa pelo vizinho mais próximo e é melhorada invertendo trechos (2-opt) e movendo paradas de posição. É uma heurística: dá uma rota boa, sem garantia de ser a ótima.
- Antes de otimizar, as paradas são ordenadas por grupo e número da casa, para que casas que caem no mesmo ponto do mapa saiam em ordem de numeração.
- A rota é aberta: sai do ponto de partida e não volta a ele.
- O trajeto, os km e o tempo de deslocamento vêm do OSRM (`/route`). O tempo não inclui o tempo de entrega em cada porta.

### Rota no Google Maps

O link usa as [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started), sem chave e sem custo. Cada link leva até 10 paradas (9 `waypoints` + o destino), sem origem, então o Maps parte de onde a pessoa está. Vai o endereço com número, ou a coordenada se o pino foi ajustado à mão. O Maps não devolve nada ao app: a entrega continua sendo marcada no Rotaxé.

### Armazenamento

Tudo fica no `localStorage` do navegador, sem conta e sem sincronização entre aparelhos.

| Chave | Conteúdo |
| --- | --- |
| `logrota.v1` | Paradas, pacotes com status, letras dos grupos e ponto de partida |
| `logrota.key` | Chave da API do Gemini, sem criptografia |
| `logrota.model` | Modelo do Gemini escolhido |
| `logrota.ceps` | Memória de CEPs. Não é apagada ao encerrar o dia |

## Histórico de edições

Cada nova alteração entra como uma linha no topo desta tabela.

| Data | Edição | Como foi verificado |
| --- | --- | --- |
| 16/12/2026 | App renomeado para **Rotaxé**; tela de entrega com os botões no rodapé e o mapa recolhido; Desfazer na hora; câmera no rodapé e botão Começar entregas; traçado da rota mantido ao recarregar; aviso de pacotes pendentes ao encerrar o dia | Teste no Edge headless em tela de 360 x 740; testes anteriores repetidos. Não testado em um celular |
| 16/12/2026 | Plano B para quando a IA falha: fila de fotos, leitura de código de barras, OCR no celular e memória de CEPs; o código de barras passa a corrigir o código lido pela IA | Teste no Edge headless com as fotos reais, OCR e código de barras reais, e Gemini simulado fora do ar, com chave errada e voltando; testes anteriores repetidos. Não testado em um celular |
| 16/12/2026 | Segunda tentativa: escolher os não entregues no Resumo e **Reorganizar e entregar de novo**, com rota refeita a partir do GPS e o motivo anterior visível | Teste no Edge headless com GPS simulado, com e sem permissão; testes anteriores repetidos |
| 16/12/2026 | Botão **Abrir a rota no Maps**, com as paradas pendentes da sacola em ordem, dividido em partes de 10 | Teste no Edge headless conferindo os links gerados; testes anteriores repetidos. Não testado no app do Google Maps em um celular |
| 16/12/2026 | Rótulo "Código do pacote" em todos os lugares onde o código aparece | Teste no Edge headless e conferência da tela; testes anteriores repetidos |
| 16/12/2026 | Correção: etiquetas do Mercado Livre pegavam o número de "Envio" no lugar do código da J&T; pacote exibido em linhas (nome, código, complemento, quem pode receber); correção: Enter na Config e em Editar descartava o que foi digitado | Teste no Edge headless reproduzindo os dois pacotes do Matadouro 165, com **resposta do Gemini simulada**; testes anteriores repetidos |
| 16/12/2026 | Código do pacote na leitura, nas sacolas, na entrega, no resumo e no texto do WhatsApp; busca por código ou nome; campo de código em Editar; prompt ajustado para preferir o código da J&T | Teste no Edge headless com **resposta do Gemini simulada**; testes anteriores repetidos. A escolha do código pela IA não foi testada com a API real |
| 16/12/2026 | Ruas longas divididas em trechos (sacolas), com ajuste manual e opção de um lado por vez; rota a pé / moto / carro, com a pé como padrão; número da casa e nome de quem chamar em destaque na entrega | Teste no Edge headless com 63 endereços fictícios (rua de 52 pacotes, caminho, sem número) e servidor de rota a pé real; testes da versão anterior repetidos |
| 16/12/2026 | Três abas (Organizar, Entregar, Resumo); separação dos pacotes por rua em grupos; entregue / não entregue por pacote, com motivo; resumo do dia; modelo padrão trocado para `gemini-3.5-flash-lite`. Dados salvos pela versão anterior são migrados | Teste no Edge headless do fluxo completo, inclusive recarregar a página e migrar dados antigos, com Nominatim e OSRM reais e **resposta do Gemini simulada** |
| 16/12/2026 | Pinos de paradas no mesmo ponto passam a ser desenhados lado a lado (antes um escondia o outro) | Teste no Edge headless e conferência da tela |
| 16/12/2026 | MVP: leitura por foto, mapa, agrupamento, rota, edição, links para Maps e Waze | Teste no Edge headless com ruas e CEPs de 6 etiquetas reais (nomes e números fictícios), Nominatim e OSRM reais e **resposta do Gemini simulada**: 6 pacotes em 5 paradas, rota de 2,6 km e ~6 min |
| 16/12/2026 | Análise de 6 etiquetas de exemplo (J&T, Mercado Livre, TikTok, Shein) para definir o formato | Todas trazem rua, bairro e CEP do destinatário; uma tem o número amassado |

## Limitações conhecidas

O ponto mais importante: a leitura das fotos pelo Gemini ainda não foi testada com a API real.

- O OpenStreetMap costuma achar a rua, mas não o número da casa. Paradas na mesma rua podem cair no mesmo ponto.
- Ruas de mesmo nome podem ser confundidas: no teste, a Estrada do Matadouro de Cajazeiras VII caiu no mesmo ponto da de Águas Claras.
- Só uma pessoa por rota, por enquanto: os dados ficam no aparelho.
- O OSRM público recusa matrizes com 150 pontos (testado; o limite é de cerca de 100). Acima disso a ordem é calculada em linha reta.
- Nominatim e OSRM são servidores públicos de demonstração, sem garantia de disponibilidade. Não servem para uso em escala.
- As fotos têm nome e endereço de clientes e são enviadas ao Google. No plano grátis do Gemini, o Google pode usar esse conteúdo para treinar modelos.
- A chave do Gemini fica no navegador de cada pessoa. Antes de distribuir o app, ela deve ir para um backend.
- O GPS não funciona no celular enquanto o app for servido em http.
- Não funciona totalmente offline: o mapa, a rota e o primeiro uso do OCR precisam de internet.
- O OCR erra em plástico amassado ou com reflexo; em 2 das 6 etiquetas de teste não achou o CEP.
- A memória de CEPs é por aparelho.

## Próximos passos

- [x] Separação por rua e fluxo de entregue / não entregue
- [x] Trechos para ruas longas e rota a pé
- [ ] Testar a leitura com fotos reais no Flash-Lite e ajustar o prompt
- [ ] Publicar em https, para acesso por link e uso do GPS
- [ ] Supabase: várias pessoas na mesma rota, ruas divididas por pessoa, chave da API fora do celular
- [ ] Guardar o GPS das entregas feitas, para acertar a porta nas próximas
- [ ] Leitura em sequência (câmera contínua), para volumes altos
- [ ] Empacotar como APK com Capacitor

# Como contribuir com o Rotaxé

## Antes de começar

- Node.js 22 (o arquivo `.nvmrc` diz a versão).
- `node server.mjs` sobe o app em `http://localhost:5173`, e o terminal mostra o endereço para abrir no celular no mesmo wifi.

## Fluxo

1. Atualize o `main`: `git checkout main` e `git pull`.
2. Crie um branch com um nome curto: `git checkout -b corrige-busca`.
3. Faça a mudança e rode `node scripts/checar.mjs`.
4. `git add`, `git commit` e `git push -u origin corrige-busca`.
5. Abra o pull request para o `main` e preencha o modelo.
6. Espere a Checagem ficar verde e a revisão antes de juntar.

## Mensagens de commit

Uma linha curta, em português, dizendo o que muda: `Corrige a busca por código do pacote`.

## Nunca

- Commitar chave, senha ou `.dev.vars`.
- Colar foto de etiqueta com dado de cliente em issue ou pull request.

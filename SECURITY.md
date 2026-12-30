# Segurança

Achou uma falha de segurança no Rotaxé? Não abra uma issue pública: avise o dono em particular pelo [LinkedIn](https://www.linkedin.com/in/iagofroes-dados).

## Regras do projeto

- A chave do Gemini fica só no servidor (`servidor/`), cadastrada com `wrangler secret put`. Ela nunca entra no código.
- `js/config.js` é público: guarda só o endereço do servidor.
- Tarefas de equipe paradas há mais de 7 dias são apagadas do servidor, porque têm nome e endereço de clientes.

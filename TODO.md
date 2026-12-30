# Anotações / Próximas Funcionalidades — Jeff Estágios

- [ ] **Adicionar identificador curto no envio de vaga**
  - Gerar/salvar um código curto e único (ex.: `#V104` ou 4–6 caracteres) para cada vaga enviada (`JobHistoryItem`).
  - Exibir o identificador na mensagem (variável `{{id}}` / rodapé opcional) e no Painel Web (aba **Histórico**).
  - Facilitar comandos rápidos de remoção e edição (ex.: `!apagar #V104`, `!editar #V104 ...`).

- [ ] **Adicionar função de editar mensagem enviada**
  - Permitir editar o texto de uma vaga já enviada usando os `messageId` / `remoteJid` já salvos em `deliveries`:
    - **WhatsApp (Baileys):** `sock.sendMessage(jid, { text: novoTexto, edit: key })` (funciona dentro da janela permitida pelo WhatsApp).
    - **Telegram (grammY):** `bot.api.editMessageText(chatId, messageId, novoHtml, { parse_mode: 'HTML' })`.
  - Atualizar também o registro em `data/db.json` (`history`) para manter o painel e os resumos sincronizados.
  - Expor via comando (`!editar <id> ...` / `/editar <id> ...`) e botão **✏️ Editar** no Painel Web (`PATCH /api/history/:id`).

- [ ] **Integrar API do Adzuna** ([publicapi.dev/adzuna-api](https://publicapi.dev/adzuna-api))
  - Suporta Brasil (`br`): `GET https://api.adzuna.com/v1/api/jobs/br/search/1`
  - **Credenciais necessárias:** conta gratuita em [developer.adzuna.com](https://developer.adzuna.com/) para gerar `app_id` e `app_key` (`ADZUNA_APP_ID`, `ADZUNA_APP_KEY`).
  - Parâmetros principais: `what=estagio`, `where=Salvador`, `content-type=application/json`.
  - Integrar como nova fonte (`src/sources/adzuna.ts`), no painel (aba Fontes), no `scanner.ts` e nos testes.

- [ ] **Integrar API do The Muse** ([publicapi.dev/the-muse-api](https://publicapi.dev/the-muse-api))
  - Endpoint v2: `GET https://www.themuse.com/api/public/v2/jobs?level=Internship&location=Remote`
  - **Credenciais necessárias:** chave gratuita em [themuse.com/developers](https://www.themuse.com/developers) (`THE_MUSE_API_KEY`, enviada no header `X-Muse-Api-Key`).
  - *Observação:* foco maior em vagas internacionais/em inglês e remotas — validar filtro de país/idioma para não poluir o grupo de Salvador & RMS.
  - Integrar como nova fonte (`src/sources/themuse.ts`), no painel (aba Fontes), no `scanner.ts` e nos testes.

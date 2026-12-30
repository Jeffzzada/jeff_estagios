# Jeff Estágios — Salvador & RMS (`bot_estagios`)

Bot automatizado em **Node.js + TypeScript** para buscar, filtrar e monitorar vagas de estágio em **Salvador e Região Metropolitana (RMS)** + **Remoto**, enviando alertas formatados para **WhatsApp** e **Telegram** com **Painel Web** local e remoto (via Cloudflare Tunnel).

---

## Fontes Suportadas

- **Gupy** (`portal.gupy.io`): busca em Bahia + vagas remotas via `__NEXT_DATA__`, remove textos institucionais antes de `Responsabilidades e atribuições`, descarta anúncios com mais de 90 dias ou prazo vencido e confere o `status` real da página de detalhe antes de disparar (`closed`/`canceled`/`frozen` são ignoradas).
- **CIEE** (`api.ciee.org.br`): consulta a vitrine pública de estágios por código IBGE dos municípios da RMS.
- **Nube** (`nube.com.br`): listagem pública filtrando BA/RMS/Home Office com enriquecimento de cursos e requisitos apenas nas vagas novas.
- **Super Estágios** (`superestagios.com.br`): coleta listagem e detalhes com suporte a nível superior, bolsa, benefícios, horário e detecção segura de modalidade.
- **IEL Bahia** (`ielbahia.com.br`): API JSON pública (`getVagas.php`) com nomes limpos dos cursos elegíveis, bolsa, benefícios e horário.
- **Empregare** (`empregare.com`): API/listagem pública e leitura detalhada de páginas (`JobPosting` JSON-LD / HTML).
- **Adzuna API** (`api.adzuna.com/v1/api/jobs/br`): API oficial gratuita (requer `ADZUNA_APP_ID` e `ADZUNA_APP_KEY` em [developer.adzuna.com](https://developer.adzuna.com/)); busca em Salvador + remoto opcional, extrai faixa salarial em `R$` e descarta anúncios com mais de 90 dias.
- **Jobicy API** (`jobicy.com/api/v2/remote-jobs`): API pública **gratuita e sem chave** focada em vagas **remotas** (`geo=brazil` por padrão, configurável para `brazil,latam`), com filtro estrito para estágios (`intern`/`internship`/`estágio`) e descarte de vagas vencidas ou com mais de 90 dias.
- **LinkedIn** (`jobs-guest`): consulta pública com pausa automática em caso de `429`/`authwall`.
- **Alertas de E-mail (IMAP)**: ideal para receber alertas do LinkedIn/CIEE/Gupy/Nube sem bloqueios de IP (ex.: regra de encaminhamento do Outlook para Gmail com Senha de App). Decodifica **MIME `multipart/*`, `base64` e `quoted-printable`**, lê título/empresa/localização por cartão nos digests multi-vaga do LinkedIn, limpa parâmetros de rastreamento, remove o cabeçalho `ENC:` e o rodapé pessoal do destinatário, e usa janela de 72h.
- **Monitor de Canais/Grupos**: Telegram Userbot (`teleproto`) + grupos do WhatsApp (`@whiskeysockets/baileys`) com filtro automático pelos cursos e cidades ativos.

---

## Funcionalidades Principais

- **Correlação rigorosa de cursos:** prioriza listas explícitas de cursos (`Cursos:`, `Requisitos:`, `Curso elegível:`), ignora seções de *Diferenciais/Desejável*, diferencia vagas exclusivamente técnicas/nível médio de nível superior e evita falsos positivos (ex.: `"Conhecimento em Informática"` ou siglas curtas como `TI`/`ADM`).
- **Template, identificador curto, marca d'água e motivo do envio:**
  - Variáveis disponíveis: `{{id}}`, `{{titulo}}`, `{{cursos}}`, `{{empresa}}`, `{{local}}`, `{{modalidade}}`, `{{bolsa}}`, `{{beneficios}}`, `{{horario}}`, `{{resumo}}`, `{{motivo}}`, `{{fonte}}`, `{{link}}`.
  - **Identificador curto (`#V001`, `#V002`...):** adicionado automaticamente em toda vaga enviada (`showJobId: true`) e exibido no **Histórico**, facilitando editar e remover vagas pelos comandos.
  - **Marca d'água/rodapé configurável** aplicada automaticamente a toda vaga enviada (sem duplicar se o link já estiver no template).
  - **Motivo do envio (`matchReason`):** salvo automaticamente no histórico com cidade/modalidade e o termo exato que gerou o match, exibido e editável no Painel Web (**🎯 Motivo**) e opcionalmente incluído na mensagem dos grupos (`showMatchReason`).
- **Edição e remoção de vaga enviada:**
  - **Editar:** edita a mensagem nos grupos (WhatsApp via Baileys `edit: key` e Telegram via `editMessageText`) e atualiza o histórico. Disponível via `!editar #V001 <texto>`, `/editar #V001 <texto>` e botão **✏️ Editar** no painel.
  - **Remover:** apaga a mensagem nos grupos (WhatsApp/Telegram) onde há `messageId` salvo e remove do histórico/resumos, mantendo a vaga no cache dedup para não ser reenviada. Disponível via `!apagar #V001`, `/apagar #V001` e botão **🗑️ Remover** no painel.
- **Vagas manuais (`!addvaga` / `/addvaga`) e leitura retroativa:**
  - Lê links dedicados (Empregare, Gupy via `__NEXT_DATA__.props.pageProps.job`, LinkedIn ou páginas Schema.org `JobPosting`).
  - Extrai contatos (e-mail/assunto e WhatsApp) de posts em texto.
  - Lê artes/flyers via **OCR** (Gemini Vision gratuito ou `tesseract` local no Termux).
  - Aceita linha opcional `motivo: ...` / `obs: ...` para registrar o motivo personalizado.
  - Registra automaticamente vagas postadas manualmente nos grupos de destino (por link ou palavras-chave/hashtags configuráveis) e permite importação retroativa via `!lerhistorico` ou upload de exportação `.txt` do WhatsApp.
- **Resumos automáticos e sob demanda:** consolidado **diário**, **semanal** e **mensal** (fuso de Salvador) com contagem de automáticas e manuais e localidades normalizadas.
- **Painel Web local e online:** configuração de fontes, teste IMAP em tempo real, filtros de cursos/cidades, histórico com edição de motivo e remoção, prévia ao vivo, logs e túnel grátis via Cloudflare Tunnel (`!painel` / `/painel`).

---

## Cursos e Cidades (RMS)

- **7 cursos pré-selecionados:** Análise e Desenvolvimento de Sistemas (ADS), Engenharia da Computação, Engenharia de Controle e Automação, Engenharia Mecânica, Administração, Ciências Contábeis e Farmácia (além de outros presets e cursos personalizados pelo painel ou comandos).
- **13 cidades da RMS disponíveis:** Salvador, Lauro de Freitas, Camaçari, Simões Filho, Candeias, Dias d'Ávila, Mata de São João, Pojuca, São Sebastião do Passé, Madre de Deus, São Francisco do Conde, Vera Cruz e Itaparica (mais suporte a **Remoto** e **Híbrido**).

---

## Comandos (WhatsApp e Telegram)

No WhatsApp use `!` ou `/` (no Telegram use `/`):

| Comando | Função |
| --- | --- |
| `!help` / `/help` | Mostra a central de ajuda completa |
| `!buscar` / `/buscar` | Executa varredura imediata em todas as fontes ativas |
| `!addvaga <link\|texto>` | Lê link, texto ou imagem da vaga e formata/envia no padrão (aceita `previa`, `wa`, `tg`, `forcar` e `motivo:`) |
| `!mandar <cursos>` | Envia **somente no WhatsApp** os cursos pedidos (ex.: `!mandar ads, farmacia`) |
| `!enviar <curso/fonte>` | Dispara vagas filtradas em todos os canais ativos |
| `!resumo [diario\|semanal\|mensal]` | Gera/exibe resumo de vagas enviadas (automáticas + manuais) |
| `!editar #V001 <texto>` | Edita vaga já enviada nos grupos e no histórico (aceita `ultima`) |
| `!apagar [#V001\|ultima\|termo]` | Remove vaga enviada dos grupos e do histórico (mantém no dedup) |
| `!lerhistorico` | Puxa mensagens antigas do grupo no WhatsApp para os resumos |
| `!cursos` / `/editarcursos` | Lista ou edita cursos ativos (`/curso add`, `/cursos del`, `/curso somente`) |
| `!cidade ...` / `/editarcidades` | Ajusta cidades da RMS, `!remoto on\|off` e `!hibrido on\|off` |
| `!painel` / `/painel` | Liga ou exibe o link do Painel Online (`desligar`, `senha <nova>`) |
| `!parar` / `!retomar` / `!pausar` | Para imediatamente todos os envios, retoma tudo ou pausa só o agendamento |
| `!status` / `!grupos` | Mostra status do agendador, envios, dedup e destinos ativos |

---

## Variáveis de Ambiente (`.env`)

Consulte [`.env.example`](.env.example) para todas as chaves:

- **Servidor e Painel:** `HOST`, `PORT` (padrão `3010`), `PANEL_PASSWORD`, `PANEL_TUNNEL`, `CLOUDFLARED_TOKEN`, `PANEL_PUBLIC_URL`
- **Telegram / WhatsApp:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_IDS`, `WHATSAPP_ADMIN_PHONES`
- **Telegram Userbot (monitor):** `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_SESSION_STRING`
- **Alertas IMAP:** `IMAP_HOST`, `IMAP_PORT` (`993`), `IMAP_USER`, `IMAP_PASSWORD`
- **OCR de imagens (`!addvaga`):** `GEMINI_API_KEY`, `GEMINI_OCR_MODEL` (padrão `gemini-2.5-flash`), `OCR_SPACE_API_KEY`
- **APIs de vagas (Adzuna / Jobicy):** `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `ADZUNA_COUNTRY` (padrão `br`), `ADZUNA_WHERE` (padrão `Salvador`) — a **Jobicy** é gratuita e não precisa de chave no `.env`

> Os dados em runtime (`data/db.json`, sessão do WhatsApp e `.env`) ficam fora do Git. As senhas de IMAP/OCR e o token do painel são mascarados nas respostas da API.

---

## Desenvolvimento e Deploy (Windows + Termux)

```powershell
pnpm install
pnpm run typecheck
pnpm run build
pnpm test
pnpm run dev
```

Acesse o painel em `http://127.0.0.1:3010`.

Para validar, enviar para o GitHub (`origin main`), gerar pacote, fazer backup rotativo (mantém os últimos 5 arquivos em `~/bot-estagios-backups/`) e reiniciar o `bot-estagios` no Termux via PM2:

```powershell
pnpm run deploy
```

*(Script em [`scripts/deploy.ps1`](scripts/deploy.ps1); também aceita `-TermuxHost`, `-Port` e `-SkipGitPush`.)*

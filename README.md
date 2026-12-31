# chatmanager

AI Chat Manager for small shops: answers Telegram and Instagram customers from the shop's own products, collects leads, notifies the owner.

Pilot reja (o'zbekcha): [docs/PILOT_PLAN.md](docs/PILOT_PLAN.md)

## Layout
- `packages/shared` – zod schemas for the common message shape (`channel.ts`, `message.ts`)
- `apps/api` – NestJS API (Drizzle ORM + PostgreSQL)

## Run locally
```
pnpm install
docker compose up -d
cp apps/api/.env.example apps/api/.env   # export these vars, then:
pnpm --filter @chatmanager/shared build
pnpm --filter @chatmanager/api db:migrate   # runs as table owner
pnpm dev:api        # HTTP: /health, POST /webhooks/telegram
pnpm --filter @chatmanager/api dev:worker   # queue worker (separate process)
```

## Dashboard (`apps/web`, Next.js + Redux Toolkit)
`pnpm --filter @chatmanager/web dev` (port 3001). Set `NEXT_PUBLIC_API_URL` (browser-reachable API address, default `http://localhost:3000`) and make the API's `DASHBOARD_ORIGIN` equal to the dashboard's origin (CORS + Socket.IO).
- Setup checklist `/setup` (owner): owner Telegram, Telegram Business instructions (screenshots go to `apps/web/public/setup/`, see the README there), catalog import, short AI instructions; each step is derived from data and skippable, a banner reminds until done or dismissed.
- Done: login (phone + password; several shops -> choose one), sign-up (`/signup`), forgot password (`/forgot`), invite page (`/invite/<token>`), team page (`/team`, owner only), Inbox with live updates (Socket.IO), reply, ai/human/paused switch, read marks, older-message paging, reconnect gap-fill, mobile layout.
- Leads: list with status filter, call link, link to the chat, status and note editing; a new lead appears live with a toast.
- Products: search, availability toggle (staff too), create/edit/delete (owner), allergens as unknown / none / listed. Excel or CSV import in three steps (preview with row-numbered problems, column mapping, confirm); nothing changes before the last step.
- AI settings: the shop's own **script** (up to 6000 characters, in its own lower-priority prompt section), a "never say" list, rules, handoff conditions, tone, languages, working hours (owner edits, staff read). "Sinab ko'rish" is a playground: talk to the assistant with the saved or unsaved settings; nothing is saved, sent or turned into a lead, and it shows the tools used and whether it would hand off. Needs `AI_ENABLED=true` on the API process too; capped at 200 runs per shop per day. Notification settings (connect Telegram, test message, delivery log) are on the same page.
- Sessions: access token 15 min (`JWT_TTL_SECONDS`) + single-use refresh token 30 days (`REFRESH_TTL_SECONDS`), stored only as a SHA-256 hash. `POST /auth/refresh` rotates it; reusing an old one revokes the whole login (theft). `POST /auth/logout` revokes it. The dashboard renews tokens by itself (one shared refresh for parallel requests, the socket reconnects with the new token).
- `POST /conversations/:id/messages` accepts an optional `Idempotency-Key` header (8-100 chars); a retry with the same key returns the same message and sends nothing twice. The composer sets it.
- Behind a reverse proxy set `TRUST_PROXY_HOPS=1` (number of proxies), otherwise the login rate limit sees every user as the proxy's IP. Do not set it when nothing strips `X-Forwarded-For`: clients could forge their IP.
- Monthly AI budget: `AI_MONTHLY_TOKEN_LIMIT` (input+output tokens per shop per UTC month, default 3 000 000, 0 = unlimited; per shop override `tenants.monthly_token_limit`). At the limit the AI stops calling the model, hands the chat to a person and tells the owner. `GET /agent-config/usage` feeds the bar in AI settings.
- Voice messages: with `STT_ENABLED=true` a customer's voice note is downloaded (Bot API `getFile`) and transcribed by any OpenAI-compatible `/audio/transcriptions` endpoint (`STT_BASE_URL`, `STT_MODEL`, `STT_API_KEY`, optional `STT_LANGUAGE`). The transcript is stored on the message, shown in the dashboard (🎤), and given to the AI marked as automatic speech recognition. Notes over `STT_MAX_SECONDS` (120) or `STT_MAX_BYTES` (10 MB) are skipped. A failed or skipped transcription never blocks the customer: the AI asks them to write. Needs `TELEGRAM_BOT_TOKEN` on the worker. Not yet run against a real provider.
- Knowledge base ("Bilim bazasi", `/knowledge`): up to 100 short entries per shop (delivery, payment, hours, returns). The AI looks them up with the `search_knowledge` tool (keyword match, title hits count more) and is told to answer such questions only from it. Owner edits, staff read.
- Auto-return to AI: in AI settings the owner can set a quiet period (5-1440 min). The worker (every 60 s) gives chats in human mode back to the AI when nobody wrote for that long, and the AI answers a customer message nobody replied to. Paused chats are never touched.
- Instagram (Meta Messaging API; NOT yet run against Meta: the payload shapes and the Graph endpoint were written from memory of the docs and must be checked with your own test account): `GET/POST /webhooks/instagram`. Env: `INSTAGRAM_APP_SECRET` (signature, checked on the raw body), `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_GRAPH_BASE`, `SECRETS_KEY` (`openssl rand -base64 32`, encrypts account tokens). Connect a shop: `INSTAGRAM_ACCESS_TOKEN=... pnpm provision ... --instagram-account <ig account id>`. Reply rules: within 24 h of the customer's last message anyone may answer; after that only a person (not the AI) for up to 7 days using the `HUMAN_AGENT` tag (the app needs Meta's Human Agent feature); beyond that the message fails at once and the dashboard shows why. Echoes (our own sends or the owner typing in the app) are ignored. Instagram gives no customer name, so contacts show without one. Voice and images from Instagram are stored as files only.
- CRM ("Mijozlar", "Kampaniyalar"): every chat contact is a customer. Orders are added by hand or from a lead ("Sotuvga aylantirish": one order per lead, lead becomes won). Only `done` orders count. Segments are plain rules (see `src/crm/rfm.ts`): champions (3+ orders, last <=45 d), loyal (2+, <=90 d), new (1 order <=30 d), one_time (1 order, 31-180 d), at_risk (2+ orders, >90 d), lost (>180 d), none (no order yet).
- Campaigns go out through the bot to a segment. A Telegram business-chat customer has never talked to the bot, and a bot cannot start a chat, so a customer must opt in first: the owner creates a link in the customer card (`t.me/<bot>?start=c_<token>`, 7 days, single use) and sends it in the chat; tapping Start stores the private chat id and the consent. `/stop` in the bot chat withdraws it (for every shop that chat subscribed to). Sending: audience is snapshotted, one queue job per customer, worker rate 15/s, consent re-checked at send time, a customer who blocked the bot is opted out, max 1000 recipients, 3 campaigns/day, one running at a time. Instagram customers cannot receive campaigns. Not yet run against real Telegram.
- `POST /agent-config/playground` `{messages: [{role, text}], config?}` (owner only, 12/min). `THROTTLE_DISABLED=true` exists only for tests.
- The JWT is kept in `localStorage` (simple; the tradeoff is that an XSS bug could read it, so customer text is only ever rendered as text). Sessions end at token expiry or on any 401. There are no refresh tokens yet.
- Events are only hints: after every reconnect the list and the open chat are refetched, so nothing missed while offline is lost.

- Sign-up (`POST /auth/signup/start` then `POST /auth/signup`): the person gets a `t.me/<bot>?start=v_...` link, shares their own Telegram contact, the bot checks it is their account and the typed +998 number, then sends a 6-digit code (Redis, hashed, 10 min, 5 tries). The code creates shop + owner + membership + AI settings in one SQL function (`create_shop`), which `pnpm provision` uses too (`--phone +998...` optional). Needs `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, the webhook with `allowed_updates` including `message`, and the worker running. Not yet run against real Telegram.
- Login: `POST /auth/login {phone, password}`. One shop = a session at once; several shops = `{status:'choose_shop', selectionToken, shops}` and then `POST /auth/select-shop`. 10 wrong passwords per phone lock it for 15 minutes (on top of the per-IP limit). Forgot password: `POST /auth/password-reset/start` + `POST /auth/password-reset {sessionId, code, password}` (same Telegram code; ends all that person's sessions). `{shop, login, password}` still works for accounts made by `provision` without `--phone`.
- Team (owner only): `GET /team/members`, `DELETE /team/members/:id`, `POST/GET /team/invitations`, `DELETE /team/invitations/:id`. An invitation is a link `<DASHBOARD_ORIGIN>/invite/<token>` (token stored only as a hash, single use, 48 h). The invited person opens `GET /auth/invite/:token`, verifies their phone through the bot (`POST /auth/invite/start`), then `POST /auth/invite/accept` (name + password only for new people). Removing someone ends their refresh tokens, refuses their access token at once and closes their sockets; the last owner cannot be removed. Roles: owner = everything; operator = Inbox, Leads, Customers, viewing products (settings pages, including reading them, are owner-only, `@Roles('owner')`). A dashboard reply stores the sender's name (`sentByName`).
- Telegram Business, self-serve: when the owner connects our bot (Telegram > Settings > Business > Chatbots) Telegram sends a `business_connection` update (the webhook's `allowed_updates` must include `business_connection`). The worker ties it to the shop whose `owner_telegram_chat_id` equals the update's `user_chat_id` (so the owner must first do "connect my Telegram"), stores it in `channel_connections` (`inactive` when the bot is switched off or may not reply) and confirms in the owner's chat. A connection id of another shop is never taken over; an account that owns two shops is refused. `GET /onboarding` returns the setup checklist (derived from data), `POST/DELETE /onboarding/dismiss` hides/shows it. Not yet run against real Telegram.

- Real Telegram test: `docs/TELEGRAM_BUSINESS_TEST_UZ.md` (step by step, in Uzbek). `pnpm --filter @chatmanager/api telegram:doctor` checks token, bot Business Mode, webhook and allowed_updates; `telegram:webhook set <https url>` sets the webhook with the right parameters.

## Onboarding a shop (manual for now)
```
MIGRATION_DATABASE_URL=... pnpm --filter @chatmanager/api provision -- \
  --slug termiz-tort --name "Termiz Tort" --login owner --password '<10+ chars>' \
  --telegram-connection <business_connection_id>
```

## API (all except `/auth/login` and webhooks need `Authorization: Bearer <jwt>`)
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | `{shop, login, password}` -> `{accessToken}`; 10 tries/min/IP |
| GET | `/conversations?limit=&cursor=` | newest first; opaque `nextCursor` |
| GET | `/conversations/:id/messages?limit=&before=<seq>` | older page, chronological |
| GET | `/conversations/:id/messages?after=<seq>` | gap fill after reconnect, oldest first |
| POST | `/conversations/:id/messages` | `{text}`; saved as pending, switches to human mode, queued |
| PATCH | `/conversations/:id/mode` | `{mode: ai\|human\|paused}` |
| POST | `/conversations/:id/read` | clears unread count |
| GET / PUT | `/agent-config` | the shop's rules; PUT is owner-only and bumps `version` |
| GET | `/leads?status=&limit=&cursor=` | newest first |
| GET / PATCH | `/leads/:id` | PATCH `{status: new\|contacted\|won\|lost, note}` (agents too) |
| GET / PATCH | `/notify-settings` | `{channel: telegram\|call, phone}`; PATCH is owner-only |
| POST | `/notify-settings/telegram-link` | one-time `t.me` link (15 min) that connects the owner's chat |
| POST | `/notify-settings/test` | queues a real test message to the owner |
| GET / DELETE | `/notify-settings/history`, `/notify-settings/telegram` | delivery log; disconnect |

Socket.IO: connect with `auth: { token }`. Events: `message:new`, `message:updated`, `conversation:updated`, `lead:new`, `lead:updated`, `ai:typing`, `notify:failed`. Emitted only after the DB commit; on reconnect call `messages?after=<last seq>`.

## Product catalog (owner only, `Authorization: Bearer ...`)
Import is three steps, and nothing touches the catalog until the last one:
1. `POST /products/import` (multipart field `file`, .xlsx or CSV up to 5 MB / 5000 rows). The file type is detected from its content. Returns a preview: guessed column mapping (Uzbek, Russian and English headers), counts of new / updated / invalid rows, and every problem with its row number.
2. `PUT /products/import/:id/mapping` `{ "mapping": { "name": 0, "price": 2, ... } }` if a column was guessed wrong. The file is not uploaded again.
3. `POST /products/import/:id/commit` `{ "skipInvalid": false, "missing": "keep" | "unavailable" }`. One transaction: new products are created, changed ones updated, identical ones are not touched. Refused while rows have errors unless `skipInvalid` is true.

A product is identified by its code (`sku`) if the file has one, otherwise by its normalised name, so re-importing an edited file updates instead of duplicating. An empty allergens cell means "unknown"; only an explicit "none" ("yo'q", "нет", "-") means "no allergens".

`GET/POST /products`, `GET/PATCH/DELETE /products/:id` manage single products (staff may only toggle `isAvailable`). `POST /products/reindex` re-embeds everything out of date.

Semantic search: set `EMBEDDINGS_ENABLED=true` and `VOYAGE_API_KEY`. The worker embeds new and changed products (only when their searchable text changed, not their price) and `search_products` merges keyword and vector results. Without it, search is keyword-only.

## AI agent
Off by default (the API process loads it too, only for the playground). Set `AI_ENABLED=true` and Anthropic credentials (`ANTHROPIC_API_KEY`, or `ant auth login`) for the worker.
- Every customer message queues a delayed job (`AI_DEBOUNCE_MS`); only the job of the newest message answers, so a burst gets one reply.
- The worker builds the prompt (`src/agent/prompt.ts` platform rules + the shop's `agent_configs`), runs the model with the tools `search_products`, `get_product`, `create_lead`, `handoff_to_human`, and saves the reply as a pending message that the outbound queue sends.
- Right before saving, the conversation row is locked and the mode and newest message are re-checked, so a reply is never sent after a human took over or the customer wrote again.
- If the model refuses, runs out of tokens, loops, or the LLM is down after all retries, the chat is handed to a human instead of staying silent.
- Model is `LLM_MODEL` (default `claude-haiku-5-5`, the "small model" of the architecture doc) behind the `LlmClient` interface; token usage and config version are stored on every AI message.

## Telling the shop owner (leads and handoffs)
One `OwnerNotifier` (`src/notifications`); how it reaches the owner is a strategy chosen by `tenants.notify_channel`:
- `telegram` (default): a bot message to the owner's own chat with name, phone, product, note and a chat link. Needs `TELEGRAM_BOT_TOKEN`; for the "connect" link also `TELEGRAM_BOT_USERNAME`, and the webhook must receive plain `message` updates (the default). The owner presses the link, then Start; no chat id is ever typed.
- `call`: a **stub** that only logs. It reports itself unavailable, so the notifier falls back to Telegram and the notification is never lost. A real provider replaces `CallStubStrategy` later.

Messages: a new lead (`create_lead`), and every handoff to a human (the model asked, or it refused, looped or the LLM was down), with the reason and the customer's last message.

Reliability: the notification row (`owner_notifications`) is written in the same transaction as the lead or handoff, so if that commits the owner is told eventually. A queue job delivers it (10 attempts, backoff up to ~30 min); a worker sweeper re-queues rows stuck in `pending` (Redis was down, worker died). Permanent errors (bot blocked, no chat connected) are not retried: the row becomes `failed` with the reason (`/notify-settings/history`) and the dashboard gets `notify:failed`. The same event never alerts twice (unique per kind + ref); the row is locked while sending. Known limit: a crash between Telegram accepting and our commit can send one message twice.

## Owner replies typed in the Telegram app

A business message whose sender is not the customer is sorted in the worker: with `sender_business_bot` it is our own bot's echo (ignored, already saved on send); without it the owner typed it on their phone. Those are saved (`out`, `sent_by=agent`, `via=channel_app`, shown as "Operator (telefondan)"), the chat switches to `human` and no AI job is queued. It is not a handoff, so no owner notification.

**Not yet confirmed against real Telegram:** that the owner's own outgoing messages reach the bot as `business_message` updates at all. Start the worker (raw updates of the `owner` and `ignore` cases are logged at debug level, which Nest prints by default), write as a customer from another phone, then answer from the owner's phone and check `from`, `chat` and `sender_business_bot` in the log. **If no owner update ever arrives, replying from the phone does not stop the AI and takeover works only through the dashboard.** The code is harmless in that case.

## Tenant isolation
Every tenant table has a row-level security policy on `app_tenant_id()`. The API connects as the non-owner role `chatmanager_app` (owners bypass RLS) and runs each request in `DbService.withTenant()`. With no tenant set, queries return zero rows. `resolve_tenant()` is the only cross-tenant lookup (webhook: connection id -> tenant).

## Tests
`pnpm --filter @chatmanager/api test`. Set `TEST_OWNER_URL`, `TEST_APP_URL` (migrated DB) and `TEST_REDIS_URL` to also run the RLS and inbox/Socket.IO integration tests. CI (`.github/workflows/ci.yml`) runs everything.

## Why Drizzle
Row-level security needs `set_config('app.tenant_id', ..., true)` (SET LOCAL) in every transaction. Drizzle exposes the transaction and raw SQL directly, so `DbService.withTenant()` is a few lines and nothing hides the query.

## LLM provider
`LLM_PROVIDER=anthropic` (default) or `gemini` (`GEMINI_API_KEY`, free Google AI Studio key; REST `generateContent`, tool calling supported). `LLM_MODEL` empty = provider default. Not yet run against the live Gemini API (tested with a fake fetch). Setup in Uzbek: `docs/LOCAL_SETUP_UZ.md`.

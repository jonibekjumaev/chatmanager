# Local setup (macOS)

Everything runs on your Mac; Telegram, Instagram, Anthropic, Voyage and STT are **off**, so no external keys are needed. You will see the dashboard and can inject fake customer messages with `curl`.

## 1. Prerequisites
```bash
# Homebrew: https://brew.sh (skip if installed)
brew install git node@22 pnpm
# Docker Desktop (Postgres+pgvector and Redis run in containers): https://www.docker.com/products/docker-desktop/
node -v    # must be v22.x (if not: brew link --overwrite node@22, or `nvm use`)
pnpm -v
docker --version
```
Open Docker Desktop once and wait until it says "running".

## 2. Clone and check out the branch
`main` is empty; the code is on the PR branch.
```bash
git clone https://github.com/jonibekjumaev/chatmanager.git
cd chatmanager
git checkout claude/project-thread-x4bp6y
pnpm install
```

## 3. Start Postgres and Redis
```bash
docker compose up -d
docker compose ps        # both "running"
```
Ports 5432 and 6379 must be free (stop a local Postgres/Redis if you have one: `brew services stop postgresql` / `redis`).
The first start creates the `chatmanager_app` role automatically (`docker/initdb`).

## 4. Environment files
```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
```
The defaults already work with docker-compose. **The API does not read `.env` by itself**, so each terminal that runs an api/worker/migrate/provision command must first do:
```bash
set -a; source apps/api/.env; set +a
```
Important: open `apps/api/.env` and **delete (or put `#` before) these empty lines**, otherwise validation fails on empty values:
`INSTAGRAM_APP_SECRET=`, `INSTAGRAM_VERIFY_TOKEN=`
(a quick way: `sed -i '' -e '/^INSTAGRAM_APP_SECRET=$/d' -e '/^INSTAGRAM_VERIFY_TOKEN=$/d' apps/api/.env`)

| Variable | Needed? | Notes |
|---|---|---|
| `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `REDIS_URL` | required | defaults match docker-compose |
| `JWT_SECRET` (32+ chars), `TELEGRAM_WEBHOOK_SECRET` (8+ chars) | required | example values are fine locally |
| `PORT`, `DASHBOARD_ORIGIN` | required | 3000 and `http://localhost:3001` |
| `AI_ENABLED=false` | keep | `true` turns the AI on; needs `ANTHROPIC_API_KEY`, or `LLM_PROVIDER=gemini` + `GEMINI_API_KEY` (free, see `LOCAL_SETUP_UZ.md`) |
| `LLM_PROVIDER`, `GEMINI_API_KEY`, `LLM_MODEL` | optional | `anthropic` (default) or `gemini`; empty `LLM_MODEL` = provider default (`gemini-2.5-flash`) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | optional | without them nothing is sent to Telegram (owner notices and replies fail, visible in the dashboard) |
| `EMBEDDINGS_ENABLED`, `VOYAGE_API_KEY` | optional | off = keyword search only |
| `STT_*`, `INSTAGRAM_*`, `SECRETS_KEY` | optional | leave off |
| web: `NEXT_PUBLIC_API_URL` | required | `http://localhost:3000` |

## 5. Build shared package and migrate
```bash
pnpm --filter @chatmanager/shared build
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api db:migrate
```

## 6. Create a demo shop
```bash
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api provision -- \
  --slug demo --name "Demo Shop" --login owner --password 'demo-pass-12345' \
  --telegram-connection demo-conn-1
```
Login later: shop `demo`, login `owner`, password `demo-pass-12345`.

## 7. Start the three processes (three Terminal tabs, from the repo root)
Tab 1 – API (http://localhost:3000):
```bash
set -a; source apps/api/.env; set +a
pnpm dev:api
```
Tab 2 – worker:
```bash
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api dev:worker
```
Tab 3 – dashboard (http://localhost:3001):
```bash
pnpm --filter @chatmanager/web dev
```
Check: `curl http://localhost:3000/health`

## 8. Log in
Open http://localhost:3001 and enter shop `demo`, login `owner`, password `demo-pass-12345`.

## 9. Send a fake customer message (appears live in Inbox)
```bash
curl -X POST http://localhost:3000/webhooks/telegram \
  -H 'Content-Type: application/json' \
  -H 'X-Telegram-Bot-Api-Secret-Token: change-me-please' \
  -d '{"update_id":1001,"business_message":{"message_id":1,"business_connection_id":"demo-conn-1","from":{"id":555,"first_name":"Ali"},"chat":{"id":555},"date":1766400000,"text":"Salom, tort narxi qancha?"}}'
```
Use a new `update_id` and `message_id` for every message. The secret must equal `TELEGRAM_WEBHOOK_SECRET` in your `.env`.
Then add products in the dashboard (Products → Excel/CSV import or create by hand).

## Stop / reset
```bash
# Ctrl+C in each tab, then:
docker compose down        # keeps data
docker compose down -v     # also wipes the database (then redo steps 3, 5, 6)
```

## Troubleshooting
- **`Nest can't resolve dependencies of ConversationsService (?, ...)`**: old `tsx watch` scripts (esbuild does not emit decorator metadata). Fixed: `dev`/`dev:worker` now run `node --watch -r @swc-node/register`. `git pull` and `pnpm install`, then restart.
- **`Invalid environment` / zod error on start**: you forgot `set -a; source apps/api/.env; set +a` in that tab, or empty `INSTAGRAM_*` lines are still in `.env` (step 4).
- **`ECONNREFUSED 5432/6379`**: Docker Desktop not running or `docker compose up -d` not done; check `docker compose ps`.
- **Port already in use (5432/6379/3000/3001)**: stop the other program (`lsof -i :3000`) or change the port.
- **`password authentication failed for chatmanager_app`**: the DB volume was created before the init script. Run `docker compose down -v`, `docker compose up -d`, then migrate and provision again.
- **`type "vector" does not exist` / extension error**: you are not using the `pgvector/pgvector:pg17` image; use docker compose, not a plain Postgres.
- **Node version error (`engines`)**: `node -v` must be 22 or newer.
- **Login says wrong credentials**: shop is the slug (`demo`), not the name. Login is rate limited to 10/min.
- **Dashboard shows network/CORS error**: API not running, or `DASHBOARD_ORIGIN` is not exactly `http://localhost:3001`; restart the API after changing `.env`.
- **Webhook returns 401**: header secret differs from `TELEGRAM_WEBHOOK_SECRET`. **Returns 200 but nothing appears**: the worker (tab 2) is not running, or the `business_connection_id` is not the one given to `provision`.
- **Reply from dashboard shows failed**: expected without `TELEGRAM_BOT_TOKEN`.
- **`pnpm: command not found`**: `brew install pnpm` or `corepack enable`.

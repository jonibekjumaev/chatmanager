# chatmanager

AI Chat Manager for small shops: answers Telegram and Instagram customers from the shop's own products, collects leads, notifies the owner.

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

Socket.IO: connect with `auth: { token }`. Events: `message:new`, `message:updated`, `conversation:updated`. Emitted only after the DB commit; on reconnect call `messages?after=<last seq>`.

## Tenant isolation
Every tenant table has a row-level security policy on `app_tenant_id()`. The API connects as the non-owner role `chatmanager_app` (owners bypass RLS) and runs each request in `DbService.withTenant()`. With no tenant set, queries return zero rows. `resolve_tenant()` is the only cross-tenant lookup (webhook: connection id -> tenant).

## Tests
`pnpm --filter @chatmanager/api test`. Set `TEST_OWNER_URL`, `TEST_APP_URL` (migrated DB) and `TEST_REDIS_URL` to also run the RLS and inbox/Socket.IO integration tests. CI (`.github/workflows/ci.yml`) runs everything.

## Why Drizzle
Row-level security needs `set_config('app.tenant_id', ..., true)` (SET LOCAL) in every transaction. Drizzle exposes the transaction and raw SQL directly, so `DbService.withTenant()` is a few lines and nothing hides the query.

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

## Tenant isolation
Every tenant table has a row-level security policy on `app_tenant_id()`. The API connects as the non-owner role `chatmanager_app` (owners bypass RLS) and runs each request in `DbService.withTenant()`. With no tenant set, queries return zero rows. `resolve_tenant()` is the only cross-tenant lookup (webhook: connection id -> tenant).

## Tests
`pnpm --filter @chatmanager/api test`. Set `TEST_OWNER_URL` and `TEST_APP_URL` (migrated DB) to also run the RLS integration tests.

## Why Drizzle
Row-level security needs `set_config('app.tenant_id', ..., true)` (SET LOCAL) in every transaction. Drizzle exposes the transaction and raw SQL directly, so `DbService.withTenant()` is a few lines and nothing hides the query.

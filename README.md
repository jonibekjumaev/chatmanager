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
pnpm dev:api
curl localhost:3000/health
```

## Why Drizzle
Row-level security needs `set_config('app.tenant_id', ..., true)` (SET LOCAL) in every transaction. Drizzle exposes the transaction and raw SQL directly, so `DbService.withTenant()` is a few lines and nothing hides the query.

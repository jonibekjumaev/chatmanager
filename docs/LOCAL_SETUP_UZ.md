# MacBook'da ishga tushirish (Gemini bilan, bepul)

Bu qo'llanma loyihani GitHub'dan yuklab, MacBook'da **bepul Gemini API key** bilan sinash uchun. Hamma narsa o'z kompyuteringda ishlaydi.

> Eslatma: AI javobi Gemini orqali ishlaydi (`LLM_PROVIDER=gemini`). Default hali ham Anthropic, ya'ni env o'zgartirmasang hech narsa o'zgarmaydi.

## 0. Gemini API key olish (bepul)
1. https://aistudio.google.com/apikey ga kir, Google akkauntingdan login qil.
2. **Create API key** bosib, key'ni nusxala (`AIza...`). Bu key'ni hech kimga ko'rsatma va GitHub'ga yuklama.
3. Free tier'da limit bor (daqiqasiga so'rovlar soni cheklangan). Kod 429 xatoda o'zi 2 marta qayta urinadi. Free tier'da Google so'rovlarni modelni yaxshilash uchun ishlatishi mumkin, shuning uchun haqiqiy mijoz ma'lumotini sinov paytida kiritma.

## 1. Kerakli dasturlar
```bash
# Homebrew: https://brew.sh (o'rnatilgan bo'lsa o'tkazib yubor)
brew install git node@22 pnpm
# Docker Desktop (Postgres+pgvector va Redis konteynerda ishlaydi): https://www.docker.com/products/docker-desktop/
node -v     # v22.x bo'lishi kerak (bo'lmasa: brew link --overwrite node@22)
pnpm -v
docker --version
```
Docker Desktop'ni bir marta ochib, "running" bo'lguncha kut.

## 2. Kodni yuklash
`main` hozircha bo'sh, kod PR branch'ida:
```bash
git clone https://github.com/jonibekjumaev/chatmanager.git
cd chatmanager
git checkout claude/project-thread-x4bp6y
pnpm install
```

## 3. Postgres va Redis'ni ishga tushirish
```bash
docker compose up -d
docker compose ps       # ikkalasi "running" bo'lsin
```
5432 va 6379 portlar bo'sh bo'lishi kerak (lokal Postgres/Redis bo'lsa: `brew services stop postgresql`).

## 4. Env fayllar
```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
```
`apps/api/.env` ni ochib (`open -e apps/api/.env`) quyidagicha o'zgartir:
```
AI_ENABLED=true
LLM_PROVIDER=gemini
GEMINI_API_KEY=AIza...sening_keying
LLM_MODEL=gemini-2.5-flash
```
Bo'sh qatorlarni o'chir (aks holda validation xato beradi):
```bash
sed -i '' -e '/^INSTAGRAM_APP_SECRET=$/d' -e '/^INSTAGRAM_VERIFY_TOKEN=$/d' apps/api/.env
```
Muhim: API `.env` ni o'zi o'qimaydi. api/worker/migrate/provision ishlatadigan **har bir Terminal tab'da** avval shuni yoz:
```bash
set -a; source apps/api/.env; set +a
```
Model nomlari: `gemini-2.5-flash` (tavsiya, free tier, tool calling bor), arzonroq/tezroq: `gemini-2.5-flash-lite`. Google modellarni vaqti-vaqti bilan yangilaydi, ro'yxat: https://ai.google.dev/gemini-api/docs/pricing (free tier ustuniga qara). Model topilmasa 404 xato chiqadi, shunda `LLM_MODEL` ni almashtir.

## 5. Migration (bazani tayyorlash)
```bash
pnpm --filter @chatmanager/shared build
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api db:migrate
```

## 6. Demo do'kon (tenant) yaratish
```bash
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api provision -- \
  --slug demo --name "Demo Shop" --login owner --password 'demo-pass-12345' \
  --telegram-connection demo-conn-1
```
Login: shop `demo`, login `owner`, parol `demo-pass-12345`.

## 7. Uch jarayonni ishga tushirish (3 ta Terminal tab, repo ildizida)
Tab 1, API (http://localhost:3000):
```bash
set -a; source apps/api/.env; set +a
pnpm dev:api
```
Tab 2, worker (AI javobni aynan shu yerda yozadi):
```bash
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api dev:worker
```
Tab 3, dashboard (http://localhost:3001):
```bash
pnpm --filter @chatmanager/web dev
```
Tekshirish: `curl http://localhost:3000/health`

## 8. Dashboard'ga kirish va mahsulot qo'shish
http://localhost:3001 ga kir: shop `demo`, login `owner`, parol `demo-pass-12345`.
**Products** bo'limida mahsulotlarni qo'lda yoki Excel/CSV bilan qo'sh. AI faqat shu mahsulotlardan javob beradi.

## 9. AI'ni Gemini bilan sinash
Yo'l A: dashboard'da **AI settings → Sinab ko'rish (playground)**. Mijoz sifatida yoz, AI javobi va ishlatgan tool'lari ko'rinadi. Eng oson yo'l. (API jarayoni ham `AI_ENABLED=true` bilan ishlayotgan bo'lishi kerak.)

Yo'l B: soxta Telegram xabari yuborish (Inbox'da jonli chiqadi, worker AI orqali javob yozadi):
```bash
curl -X POST http://localhost:3000/webhooks/telegram \
  -H 'Content-Type: application/json' \
  -H 'X-Telegram-Bot-Api-Secret-Token: change-me-please' \
  -d '{"update_id":1001,"business_message":{"message_id":1,"business_connection_id":"demo-conn-1","from":{"id":555,"first_name":"Ali"},"chat":{"id":555},"date":1766400000,"text":"Salom, tort narxi qancha?"}}'
```
Har xabarda `update_id` va `message_id` ni yangila. Javob Telegram'ga bot token bo'lmasa yetib bormaydi (dashboard'da "failed" ko'rinadi), bu normal; AI javobining o'zi Inbox'da ko'rinadi.

Worker logida `ai ... failed: Gemini API 4xx` chiqsa: 400/403 = key noto'g'ri, 404 = model nomi noto'g'ri, 429 = limit tugadi (biroz kut).

## 9b. Gemini embeddings (ixtiyoriy, bepul): ma'no bo'yicha qidiruv
Oddiy so'z qidiruvi (diska, balon, xato yozilgan so'zlar ham) embeddings'siz ishlaydi. Embeddings qo'shsang "desert" deb so'raganda "tort" ham topiladi. Default o'chiq. Yoqish uchun `apps/api/.env` ga (GEMINI_API_KEY allaqachon bor):
```
EMBEDDINGS_ENABLED=true
EMBEDDINGS_PROVIDER=gemini
```
`EMBEDDING_MODEL` ni bo'sh qoldir yoki o'chir (default `gemini-embedding-001`, 1024 o'lchamli vektor). Keyin `pnpm --filter @chatmanager/api db:migrate` (yangi migratsiya 0012) va API + worker'ni qayta ishga tushir. Worker start bo'lganda bazadagi **hamma eski mahsulotlarni o'zi embed qiladi** (logda `embedding backfill queued for 1 shop(s)`). Yangi/o'zgargan mahsulotlar keyin avtomatik embed bo'ladi. Provayderni almashtirsang (voyage <-> gemini) hammasi qayta embed qilinadi.
Voyage kerak bo'lsa: `EMBEDDINGS_PROVIDER=voyage` + `VOYAGE_API_KEY=...`.

## 10. Haqiqiy Telegram bot ulash (ixtiyoriy)
Bu kod mijozlar bilan **Telegram Business** orqali ishlaydi (do'kon egasida Telegram Premium bo'lishi kerak). Oddiy bot chati mijoz uchun emas. Bot token bilan nima qilish mumkin:
1. Telegram'da @BotFather → `/newbot` → token va username ol.
2. `.env` ga yoz: `TELEGRAM_BOT_TOKEN=...`, `TELEGRAM_BOT_USERNAME=bot_username` (@ siz). API va worker'ni qayta ishga tushir.
3. Telegram serverlari sening Mac'ingga yetib borishi uchun public URL kerak: `brew install cloudflared` → `cloudflared tunnel --url http://localhost:3000` (https://....trycloudflare.com chiqadi).
4. Webhook'ni ulash (secret `.env` dagi `TELEGRAM_WEBHOOK_SECRET` bilan bir xil):
```bash
curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d url=https://<tunnel-url>/webhooks/telegram \
  -d secret_token=change-me-please \
  -d 'allowed_updates=["message","business_message","business_connection"]'
```
5. Egasiga bildirishnoma: dashboard'da notify settings'dan Telegram link ol, bosib bot'da Start bos. Yangi lead va handoff xabarlari shu chatga keladi.
6. Haqiqiy mijoz chati (Premium kerak): Telegram → Settings → Business → Chatbots → botingni tanla. Bot `business_connection_id` oladi: uni olish uchun webhook'ni ulashdan **oldin** `curl "https://api.telegram.org/bot<TOKEN>/getUpdates"` (allowed_updates bilan `business_connection`) ichidan `id` ni ol, so'ng yangi do'kon: `provision -- --slug real --name ... --login ... --password ... --telegram-connection <id>`. Bu qism hali haqiqiy Telegram bilan sinalmagan, ishlamasa log'ni menga yubor.

### 10.1. Premium'siz sinash (faqat dev)
`apps/api/.env` ga qo'sh: `TELEGRAM_DEV_PLAIN_CONNECTION=demo-conn-1` (api va worker'ni qayta ishga tushir). Shunda botga yozilgan oddiy private xabarlar `demo` do'konning mijoz xabari bo'ladi, AI javobi oddiy bot xabari bo'lib qaytadi. `setWebhook` da `allowed_updates=["message"]` bo'lsin. Production'da hech qachon yoqma.

## To'xtatish / tozalash
```bash
# har tab'da Ctrl+C, keyin:
docker compose down        # ma'lumot saqlanadi
docker compose down -v     # bazani ham o'chiradi (3, 5, 6 qadamlarni qayta qil)
```

## Muammolar
- **`Invalid environment` / zod xato**: shu tab'da `set -a; source apps/api/.env; set +a` yozmagansan, yoki `.env` da bo'sh `INSTAGRAM_*` qatorlar qolgan.
- **`LLM_PROVIDER=gemini needs GEMINI_API_KEY`**: key `.env` da yo'q yoki API'ni qayta ishga tushirmagansan.
- **AI javob bermayapti**: `AI_ENABLED=true` va worker (Tab 2) ishlayotganini tekshir; chat "human" rejimda bo'lsa AI yozmaydi.
- **`ECONNREFUSED 5432/6379`**: Docker Desktop yoqilmagan yoki `docker compose up -d` qilinmagan.
- **Port band**: `lsof -i :3000` bilan topib to'xtat.
- **Dashboard CORS xatosi**: `DASHBOARD_ORIGIN` aynan `http://localhost:3001` bo'lsin, API'ni qayta ishga tushir.
- Boshqa muammolar: `docs/LOCAL_SETUP.md` (inglizcha) oxiridagi Troubleshooting.

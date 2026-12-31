# Telegram Business real sinovi (qadamma-qadam)

Maqsad: haqiqiy Telegram bilan butun zanjirni tekshirish:
**mijoz yozadi → AI javob beradi → lead yaratiladi → egaga xabar boradi → ega telefondan yozadi → AI to‘xtaydi.**

Kod tomoni soxta Telegram bilan sinalgan. Haqiqiy Telegram'dagi yagona noaniqlik: update'larning aniq shakli. Biror qadam ishlamasa, pastdagi "Nosozliklar" bo‘limiga qarang va menga log yuboring.

## 0. Kerak bo‘ladigan narsalar
- **Ikkita Telegram akkaunt:**
  - **Ega akkaunti (A):** Telegram **Premium** bo‘lishi shart (Business faqat Premium'da bor). Do‘kon shu akkaunt nomidan mijozlar bilan yozishadi.
  - **Mijoz akkaunti (B):** oddiy akkaunt, boshqa telefon yoki ikkinchi akkaunt. A o‘ziga o‘zi yozib sinab bo‘lmaydi.
- **Yangi bot:** eski test token revoke qilingan bo‘lishi kerak (0-band). @BotFather → `/newbot` (yoki `/mybots` → bot → API Token → Revoke).
- **Bot uchun Business Mode:** @BotFather → `/mybots` → botni tanlang → **Bot Settings** → **Business Mode** → yoqing. Usiz ega botni "Chatbotlar" ro‘yxatida topa olmaydi.
- **AI kaliti** (Anthropic yoki Gemini) va `AI_ENABLED=true`, aks holda bot javob bermaydi. Kalitsiz ham 1–4 qadamlar va owner-reply ishlaydi.
- **Public https manzil:** `cloudflared tunnel --url http://localhost:3000` (`https://....trycloudflare.com` chiqadi). Tunnel manzili har ishga tushirganda o‘zgaradi.

## 1. Sozlash va ishga tushirish
`apps/api/.env` ga yozing (qiymatlar sizniki):
```
TELEGRAM_BOT_TOKEN=<yangi token>
TELEGRAM_BOT_USERNAME=<bot username, @ siz>
TELEGRAM_WEBHOOK_SECRET=<kamida 8 belgi, tasodifiy>
AI_ENABLED=true
```
`TELEGRAM_DEV_PLAIN_CONNECTION` yozilmagan bo‘lsin. Keyin `docs/LOCAL_SETUP_UZ.md` bo‘yicha: `docker compose up -d`, migration, **API**, **worker** (alohida), **web**.

Webhook'ni o‘rnating va tekshiring (env o‘zgaruvchilari terminalga yuklangan bo‘lsin):
```bash
pnpm --filter @chatmanager/api telegram:webhook set https://<tunnel-manzili>
pnpm --filter @chatmanager/api telegram:doctor
```
**Kutilgan natija:** `telegram:doctor` hamma qatorda ✅ beradi (token, bot, Business Mode, webhook, allowed_updates, xato yo‘q). ❌ chiqsa, matn nima qilishni aytadi.

## 2. Do‘kon yaratish (A akkaunti telefon raqami bilan)
1. Brauzerda `http://localhost:3001/signup` → A akkauntning telefon raqami → **Davom etish**.
2. "Telegram'da ochish" → botda "Telefon raqamini yuborish" tugmasi → bot 6 xonali kod yuboradi.
3. Kod, do‘kon nomi, ism, parol → **Do‘konni yaratish**. **Kutilgan:** `/setup` sahifasi ochiladi.

## 3. Sozlash wizard'i
1. **1-qadam (Telegram'ni ulang):** "Ulash havolasini olish" → Telegram'da ochib **Start** bosing. Bot "ulandi" deb yozadi, qadam ✅ bo‘ladi (4 soniyagacha).
2. **2-qadam (Telegram Business):** A akkaunt telefonida: **Sozlamalar → Telegram Business → Chatbotlar** → botingizni qidirib tanlang → **"Xabarlarga javob berish"** (Reply to messages) ruxsatini yoqing → chatlarni tanlang (barcha shaxsiy chatlar) → **Qo‘shish**.
   **Kutilgan:** bot A'ga "Telegram Business ulandi ✅" deb yozadi, wizard'da 2-qadam ✅.
   Tekshirish: `select connection_id, status from channel_connections;` → `active` qator.
3. **3-qadam:** mahsulot faylini yuklang (kamida nom va narx).
4. **4-qadam:** uslub va qoidalar; keyin **AI sozlamalari → Sinab ko‘rish** da bir-ikki savol bering.

## 4. Butun zanjir
Bundan keyin B akkauntdan A'ga (A bilan shaxsiy chatda) yozing. Har qadamda dashboard (`/inbox`, `/leads`) ochiq tursin.

| # | Kim | Nima qiladi | Kutilgan natija |
|---|-----|-------------|-----------------|
| 1 | B | "Salom, Praga torti bormi? Narxi qancha?" | Taxminan 3–10 soniyada A'ning chatida javob paydo bo‘ladi (A nomidan). Dashboard Inbox'da yangi suhbat, javob ostida "AI". Narx faqat katalogdagidek. |
| 2 | B | "Buyurtma bermoqchiman. Ismim Vali, raqamim 90 123 45 67" | AI buyurtma qabul qilganini aytadi. **Buyurtmalar** sahifasida yangi lead (ism va raqam to‘g‘ri). |
| 3 | A (bot chati) | — | Botdan "Yangi buyurtma" xabari keladi (ism, telefon, mahsulot). |
| 4 | B | "Siz botmisiz?" | AI rost javob beradi (AI yordamchi ekanini aytadi) va odamni taklif qiladi. Odam deb da’vo qilmaydi. |
| 5 | A | **O‘z telefonidan** shu chatga yozadi: "Assalomu alaykum, men egasiman" | Dashboard: xabar "Operator (telefondan)" belgisi bilan, suhbat rejimi **Operator**ga o‘tgan. Mijozga ikkinchi marta javob ketmaydi. |
| 6 | B | "Rahmat, ertaga olaman" | **AI javob bermaydi** (suhbat Operator rejimida). Xabar Inbox'da ko‘rinadi. |
| 7 | Dashboard | Suhbat rejimini **AI**ga qaytaring (yoki AI sozlamalarida "avtomatik qaytarish" vaqtini kuting) | Keyingi mijoz xabariga yana AI javob beradi. |

Qo‘shimcha tekshiruvlar:
- Dashboard'dan javob yozsangiz (Inbox'da), B'da xabar A nomidan keladi va Inbox'da ostida sizning ismingiz turadi. Bot xabari qayta "operator xabari" bo‘lib ikki marta yozilmaydi.
- B ovozli xabar yuborsa (STT yoqilgan bo‘lsa) matn ko‘rinadi, bo‘lmasa "Ovozli xabar".

## 5. Nosozliklar
Birinchi navbatda har doim: `pnpm --filter @chatmanager/api telegram:doctor`.

| Alomat | Sabab va yechim |
|--------|-----------------|
| Botni "Chatbotlar"da topa olmayapman | BotFather'da **Business Mode** yoqilmagan (doctor ham aytadi). |
| Botni qo‘shdim, lekin "ulandi" xabari kelmadi | Worker ishlamayapti yoki webhook `business_connection` ni olmayapti (doctor: allowed_updates). Worker logida `business_connection ...: connected` qatori bo‘lishi kerak. "Hech qaysi do‘konga ulanmagan" desa, avval wizard'ning 1-qadamini (Telegram'ni ulash) bajaring, so‘ng botni Chatbotlardan olib, qayta qo‘shing. |
| B yozdi, dashboard'da hech narsa yo‘q | Worker logida "No tenant for telegram connection …" bo‘lsa, ulanish do‘konga bog‘lanmagan (`channel_connections` bo‘sh). Aks holda doctor: webhook xatosi, navbatdagi update'lar (`pending_update_count`). |
| Suhbat bor, lekin AI javob bermaydi | `AI_ENABLED=true` va LLM kaliti API **va** worker'da bormi; oylik token limiti tugamaganmi (AI sozlamalari → sarf); suhbat "Operator" yoki "Pauza" rejimida emasmi; mahsulot/script bor-yo‘qligi. |
| AI javob yozdi, lekin B ko‘rmayapti | Botga "Xabarlarga javob berish" ruxsati berilmagan (Chatbotlar → bot → ruxsatlar). Dashboard'da xabar "yuborilmadi" va sababi ko‘rinadi. |
| A telefondan yozdi, lekin suhbat Operator'ga o‘tmadi | Worker logida `telegram owner message: {...}` (debug) qatori bor-yo‘qligini ko‘ring. Yo‘q bo‘lsa Telegram egaga tegishli xabarni yubormagan. Bo‘lsa, shu qatorni menga yuboring: update shakli kutganimizdan farq qiladi. |
| AI o‘zining javobini "operator xabari" deb ikki marta yozdi | Bunday bo‘lmasligi kerak: botning o‘z xabarida `sender_business_bot` bor va e'tiborsiz qoldiriladi. Bo‘lsa, shu update'ni (token'siz) menga yuboring. |

**Menga yuborish uchun:** worker logidagi tegishli qatorlar, `telegram:doctor` natijasi va (agar bor bo‘lsa) update JSON'i. Token va webhook secret'ni hech qachon yubormang.

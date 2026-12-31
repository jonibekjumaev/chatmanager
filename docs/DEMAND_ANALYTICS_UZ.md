# Mahsulot talabi tahlili (Talab sahifasi)

AI mijoz uchun `search_products` chaqirganda har safar `product_interest_events` jadvaliga yoziladi:
- topilgan har bir mahsulot uchun bitta qator (so‘rov matni, mahsulot, mavjudmi);
- hech narsa topilmasa, mahsulotsiz bitta qator (`matched = false`).

Bo‘sh so‘rov ("nimalar bor?") yozilmaydi. Sinov oynasi (Playground) ham yozmaydi. Yozishda xato bo‘lsa, mijozga javob baribir ketadi.

Hisobotda bir mijoz (suhbat) bir mahsulotni necha marta so‘rasa ham **bitta** so‘rov hisoblanadi. Faqat ega ko‘radi: dashboard → **Talab** (`GET /analytics/demand?days=1|7|30|90`).

## Qanday tekshirasiz
1. `pnpm --filter @chatmanager/api db:migrate` (migration `0019`).
2. Mijoz akkauntidan do‘kon botiga yozing: "Praga tort bormi?", so‘ng katalogda yo‘q narsa: "velosiped bormi?".
3. Bazada: `select query, matched, was_available from product_interest_events order by created_at desc;` — ikkita tur qator ko‘rinadi.
4. Dashboard → **Talab**: "Praga tort" ro‘yxatda, "velosiped" esa "Katalogda yo‘q" bo‘limida.
5. Bitta mahsulotni "mavjud emas" qiling va yana so‘rang: u "Tugagan, lekin so‘ralgan" bo‘limida chiqadi.
6. Voronka: mijoz ism va raqam bersa lead, Buyurtmalar sahifasida "buyurtma bo‘ldi" desangiz "Sotib oldi" ortadi (lead mahsulot bilan bog‘langan bo‘lsa, mahsulot qatorida ham).

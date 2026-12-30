# Reja: chatmanager — birinchi do'kon pilotigacha

Tasdiqlangan: 2026-12-30 (Rich). Bu reja bo'yicha ishlaymiz.

## Qarorlar (o'zgarmaydi)
- Real product: self-serve sign-up va bir nechta xodim.
- Har bir do'kon o'z AI script'ini yozadi. AI faqat shu script va do'kon katalogi bo'yicha, to'liq avtomatik javob beradi. Copilot yo'q.
- AI odamdek tabiiy va qisqa yozadi. Mijoz "botmisiz?" deb so'rasa, rost javob beradi va odamni taklif qiladi.
- Boshqaruv sahifasi va mahsulot talabi tahlili.

## Ish qoidalari
- Har band alohida commit.
- Har bandni boshlashdan oldin qisqa reja.
- Tugagach "nima qilindi va qanday tekshiraman" degan izoh.
- 1-band'dan oldin users jadvalining migration rejasi ko'rsatiladi va Rich'ning OK'i kutiladi.

## 0. Xavfsizlik
- Test bot token'i revoke qilinadi (Rich qiladi), yangisi faqat `.env`'da.
- `TELEGRAM_DEV_PLAIN_CONNECTION` production'da majburan o'chiq (env validation tekshiradi).

## 1. Akkauntlar va jamoa
- Model: `tenants` (do'kon), `users` (odam, global, phone unique), `memberships` (tenant_id, user_id, role: owner|operator, status). Hozirgi users jadvalidan migration rejasi avval ko'rsatiladi.
- Sign-up: do'kon nomi, ism, telefon, parol. Telefon Telegram bot orqali 6 xonali kod bilan tasdiqlanadi. Tenant, owner user, membership va default sozlamalar BITTA transaction'da yaratiladi. `provision` skripti ham shu servisdan foydalanadi.
- Login: telefon + parol. Bir nechta do'kon bo'lsa, tanlash oynasi. JWT ichida userId, tenantId, role bo'ladi.
- Parolni tiklash Telegram kodi orqali.
- Xodimni taklif qilish: owner rolni tanlab havola yaratadi. Token hash ko'rinishida saqlanadi, bir martalik, 48 soatda eskiradi. Xodim ism, telefon, parol kiritib, kod bilan tasdiqlaydi.
- Xodimni o'chirish: membership `removed`, refresh token'lari darhol bekor qilinadi. Oxirgi owner o'chirilmaydi.
- Rollar API guard'larida tekshiriladi: owner — hamma bo'limlar; operator — Inbox, Leads, Mijozlar, Mahsulotlarni ko'rish.
- Inbox'da har bir javob qaysi xodimdan ekani ko'rinadi.
- Testlar: operator sozlamalarga kira olmaydi; o'chirilgan xodim token'i ishlamaydi; bir do'kon boshqasini ko'rmaydi.

## 2. Do'konni sozlash wizard'i (sign-up'dan keyin)
Telegram Business'ni ulash (skrinshotli yo'riqnoma bilan), katalog importi, AI script, egaga xabarnoma ulanishi. Har qadamni keyin sozlamalardan o'zgartirish mumkin.

## 3. Har bir do'kon uchun AI script
- Sozlamalarda do'kon egasi o'z script'ini yozadi: qoidalar, ton, javob uslubi, nima deyish va nima demaslik, qachon odamga o'tkazish.
- AI faqat shu script, katalog va knowledge base asosida javob beradi.
- Platform prompt (kodda) qoidalari: qisqa va tabiiy javob, "men AI yordamchiman" degan ochilish yo'q, mijoz yozgan tilda javob, telefon raqam faqat xarid paytida bir marta so'raladi, narx faqat tool'dan olinadi, "botmisiz?" degan savolga rost javob. Bu qoidalarni do'kon script'i o'zgartira olmaydi.
- Playground'da do'kon script'ini real mijozlarga chiqarishdan oldin sinab ko'radi.

## 4. Telegram Business real sinovi va owner-reply
- `telegram.adapter.ts`: egasining telefondan yozgan xabari (`from.id !== chat.id`, `sender_business_bot` yo'q) direction `out`, sent_by `agent` bilan saqlanadi va chat `human` rejimiga o'tadi. Bot'ning o'z xabari (`sender_business_bot` bor) e'tiborsiz qoldiriladi.
- Rich uchun qadamma-qadam sinov yo'riqnomasi: mijoz yozadi → AI javob beradi → lead yaratiladi → egaga xabar boradi → egasi telefondan yozadi → AI to'xtaydi.

## 5. Mahsulot talabi tahlili
- `product_interest_events`: tenant_id, conversation_id, contact_id, query, product_id (yoki NULL), matched, was_available, source, created_at. AI worker har `search_products` chaqiruvidan keyin yozadi.
- So'rovlar unikal (conversation, product) jufti bo'yicha sanaladi.
- Hisobotlar: eng ko'p so'ralgan mahsulotlar; voronka (so'radi → lead → buyurtma); katalogda yo'q, lekin so'ralgan narsalar; tugagan, lekin so'ralgan mahsulotlar.
- Yozish pilotdan OLDIN ishga tushishi kerak.

## 6. Boshqaruv sahifasi (bugun / 7 kun / 30 kun)
- Kartalar: yangi lead'lar va o'zgarish; suhbatlar va "AI o'zi hal qildi" foizi; ish vaqtidan tashqari kelgan xabarlar; buyurtmalar va lead → buyurtma konversiyasi.
- "AI o'zi hal qildi" ta'rifi: handoff bo'lmagan va egasi aralashmagan suhbatlar, mijoz kamida bitta savol bergan suhbatlar orasidan.
- Kunlar bo'yicha suhbatlar (Telegram / Instagram).
- Top 5 mahsulot va har birining voronkasi.
- So'nggi suhbatlar, holati bilan.
- Katalogda yo'q va tugagan, lekin so'ralgan ro'yxatlar.
- Lead'ni "buyurtma bo'ldi" deb bir bosishda belgilash.
- AI javob bergan va odam javob bergan suhbatlarning lead'ga aylanish foizi alohida.

## 7. Tarif va trial (to'lov provayderisiz)
tenant: `plan`, `trial_ends_at`, `paid_until`. Dashboard'da tarif va qolgan kunlar ko'rinadi. Muddat tugasa, AI javob bermaydi va egaga ogohlantirish boradi, ma'lumotlar o'chmaydi. "To'landi" holatini Rich admin skript bilan belgilaydi. Oylik AI token limiti tarifga bog'lanadi.

## 8. UI o'zbek tilida
Rus tili ikkinchi bo'lib.

## 9. Deploy
Bitta VPS, docker compose, Caddy (HTTPS), migration tartibi, Postgres kunlik backup (boshqa joyga nusxa bilan), Sentry, uptime alert. Avval reja, keyin kod.

## Parallel
Agar do'kon Instagram'da sotsa, Meta App Review hozirdan boshlanadi.

## Pilot
Birinchi do'kon o'zi sign-up qiladi, Rich u bilan birga sozlaydi. 1 hafta ishlaydi, keyin Boshqaruv sahifasidagi raqamlarni Rich olib boradi.

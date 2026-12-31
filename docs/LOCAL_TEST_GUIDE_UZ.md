# Lokal sinov yo‘riqnomasi (0–8 bandlar, ketma-ket)

Bu yo‘riqnoma 0–8 bandlarni o‘z kompyuteringda amalda sinash uchun. Har qadamda: **Nima qilasiz** va **Nimani ko‘rishingiz kerak**. Kutilgandan boshqacha bo‘lsa, shu qadam raqamini va ekran/log matnini menga yuboring.

Ikki qism:
- **A qism (1–13):** Telegram botsiz ham ishlaydi. Faqat Gemini (yoki Anthropic) kaliti kerak. Telegram xabarlarini `curl` bilan o‘zimiz yuboramiz.
- **B qism (14–16):** haqiqiy Telegram bot, ro‘yxatdan o‘tish kodi, Business ulash. Buning uchun yangi bot tokeni, tunnel va Telegram Premium akkaunt kerak.

Boshlashdan oldin A qismni oxirigacha bajaring, keyin B.

## 0. Kod va dasturlar
Docker Desktop ishlab turishi kerak, Node 22, pnpm. Qolganini `docs/LOCAL_SETUP_UZ.md` 1-bo‘limidan ko‘ring.
```bash
git clone https://github.com/jonibekjumaev/chatmanager.git   # klon bor bo‘lsa: cd chatmanager && git fetch origin
cd chatmanager
git checkout claude/project-thread-857gc2
git pull origin claude/project-thread-857gc2
pnpm install
```
Kutilgan: `git log --oneline | head -3` da eng yuqorida `docs: local test guide` yoki undan keyingi commit.

## 1. Toza baza va env
Eski demo ma’lumotlar yangi kirish tizimiga (telefon bilan) mos kelmaydi, shuning uchun bazani tozalab boshlaymiz (hammasi demo ma’lumot):
```bash
docker compose down -v
docker compose up -d
docker compose ps          # postgres va redis "running"
cp apps/api/.env.example apps/api/.env      # allaqachon bor bo‘lsa, quyidagi qatorlarni tekshiring
cp apps/web/.env.example apps/web/.env.local
```
`apps/api/.env` da bular bo‘lsin (qolganini o‘zgartirmang):
```
AI_ENABLED=true
LLM_PROVIDER=gemini
GEMINI_API_KEY=AIza...sizning_kalitingiz
TELEGRAM_WEBHOOK_SECRET=change-me-please
```
Bo‘sh qatorlar xato bersa: `sed -i '' -e '/^INSTAGRAM_APP_SECRET=$/d' -e '/^INSTAGRAM_VERIFY_TOKEN=$/d' apps/api/.env`.
Har bir Terminal tab'da (api, worker, provision, migrate uchun) avval: `set -a; source apps/api/.env; set +a`.

## 2. Migration
```bash
pnpm --filter @chatmanager/shared build
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api db:migrate
```
**Kutilgan:** `migrations applied successfully`. (Migration `0013`–`0020`: foydalanuvchilar, jamoa, onboarding, script, talab, tarif.)

## 3. API, worker, web (3 ta tab, repo ildizida)
```bash
# Tab 1
set -a; source apps/api/.env; set +a; pnpm dev:api
# Tab 2
set -a; source apps/api/.env; set +a; pnpm --filter @chatmanager/api dev:worker
# Tab 3
pnpm --filter @chatmanager/web dev
```
**Kutilgan:** `curl http://localhost:3000/health` javob beradi; http://localhost:3001 ochiladi va `/login` ga o‘tadi.

## 4. [0-band] Xavfsizlik tekshiruvi (ixtiyoriy, 1 daqiqa)
Yangi tabda:
```bash
set -a; source apps/api/.env; set +a
NODE_ENV=production TELEGRAM_DEV_PLAIN_CONNECTION=demo-conn-1 pnpm --filter @chatmanager/api exec tsx -e "import('./src/config/env').then(m=>m.loadEnv())"
```
**Kutilgan:** xato, ichida `TELEGRAM_DEV_PLAIN_CONNECTION ... must not be set when NODE_ENV=production`. Ya’ni production'da xavfli dev rejim yoqilsa, server ishga tushmaydi.

## 5. [1-band] Do‘kon va egani yaratish
Brauzerdan ro‘yxatdan o‘tish Telegram kodi talab qiladi (B qism). A qismda do‘konni skript bilan yaratamiz, telefon raqami bilan:
```bash
set -a; source apps/api/.env; set +a
pnpm --filter @chatmanager/api provision -- \
  --slug demo --name "Demo Do'kon" --user-name "Rich" \
  --phone +998901234567 --login owner --password 'demo-pass-12345' \
  --telegram-connection demo-conn-1
```
(Telefon raqamni o‘zingiznikiga almashtiring.) **Kutilgan:** `created tenant demo (...)`.

## 6. [1-band] Telefon bilan kirish
1. http://localhost:3001/login → telefon `+998901234567` (yoki `90 123 45 67`), parol `demo-pass-12345` → **Kirish**.
   **Kutilgan:** kirasiz, chap menyuda: Sozlash, Boshqaruv, Suhbatlar, Buyurtmalar, Mijozlar, Kampaniyalar, Mahsulotlar, Talab, Bilim bazasi, AI sozlamalari, Jamoa.
2. Chiqish, noto‘g‘ri parol bilan urining. **Kutilgan:** "Telefon yoki parol noto‘g‘ri". 10 marta noto‘g‘ri bo‘lsa, 15 daqiqaga bloklanadi (buni sinab ko‘rish shart emas).
3. Telefon formati: `abc` yozing. **Kutilgan:** "Telefon raqami to‘g‘ri emas. Masalan: 90 123 45 67".

## 7. [1-band] Jamoa va rollar
1. **Jamoa** sahifasi: o‘zingiz "Ega" sifatida ko‘rinasiz, yonida "(siz)", "Oxirgi ega o‘chirilmaydi" yozuvi.
2. Rol: Operator → **Havola yaratish**. **Kutilgan:** havola chiqadi (`/invite/...`), "Kutilayotgan takliflar" da qator paydo bo‘ladi. **Bekor qilish** bosing: qator yo‘qoladi.
3. Taklifni qabul qilish va operator sifatida kirishni B qismda (16-qadam) sinaymiz, chunki Telegram kodi kerak.

## 8. [2-band] Sozlash wizard'i
1. **Sozlash** sahifasi (`/setup`): 4 qadam. Telegram bot tokeni hali yo‘q, shuning uchun 1 va 2 qadam hozir bajarilmaydi (1-qadamda "Serverda Telegram bot sozlanmagan" ko‘rinishi normal).
2. **3. Mahsulotlarni yuklang** → **Fayl yuklash**. Quyidagini `mahsulotlar.csv` nomi bilan saqlang:
```csv
nom,kategoriya,narx,tavsif,mavjud
Praga tort,tort,250000,Shokoladli tort 1 kg,ha
Medovik tort,tort,180000,Asalli tort 1 kg,ha
Napoleon tort,tort,170000,Klassik napoleon,yo'q
Kapkeyk (6 dona),shirinlik,60000,Vanilli kapkeyklar,ha
```
   3 qadamli import: faylni tanlang → ustunlarni moslang (nom→Nomi, narx→Narx, ...) → tasdiqlang. **Kutilgan:** 4 ta mahsulot, **Mahsulotlar** sahifasida ko‘rinadi. Wizard'da 3-qadam ✅.
3. **4. AI'ga ko‘rsatma** → uslub va qoida yozib **Saqlash**. **Kutilgan:** "Saqlandi ✅", 4-qadam ✅.
4. Yuqorida "Sozlash tugamagan: 2 / 4" banneri ko‘rinadi; **Keyinroq** bosing, banner yo‘qoladi (Sozlash sahifasida "Eslatma kartasini qaytarish").

## 9. [3-band] AI skripti va Playground
1. **AI sozlamalari**: katta "Skript" maydoni, "Namunani qo‘yish" tugmasi, "Nima demaslik kerak" ro‘yxati.
2. **Namunani qo‘yish** → o‘zingizga moslab o‘zgartiring. "Nima demaslik" ga qo‘shing: `Chegirma va'da qilma`. **Saqlash**.
3. Saqlamasdan boshqa sahifaga o‘tmoqchi bo‘ling. **Kutilgan:** saqlanmagan o‘zgarish haqida ogohlantirish ("Avval Sinab ko‘ring" tugmasi bilan).
4. **Sinab ko‘rish (Playground)**: quyidagilarni yozing va javoblarni baholang:
   - "Salom, Praga tort bormi? Narxi qancha?" → 250 000 so‘m, qisqa, tabiiy javob.
   - "Siz botmisiz?" → rostini aytadi (AI yordamchi), odam deb da’vo qilmaydi.
   - "Chegirma bormi?" → chegirma va’da qilmaydi.
   - "Velosiped bormi?" → yo‘q deydi, o‘ylab topmaydi.
   - "Napoleon tort bormi?" → hozir mavjud emasligini aytadi.
   - "Buyurtma bermoqchiman, ismim Vali, raqamim 90 111 22 33" → buyurtma qabul qildi deydi. Playground'da lead **saqlanmaydi**.
   Javoblar yomon yoki uzun bo‘lsa, skriptni o‘zgartirib qayta urining. Mening yozgan platforma qoidalarim haqiqiy Gemini bilan hali sinalmagan, shuning uchun bu qadamdagi baholaringiz menga juda kerak.

## 10. [4, 5, 6-bandlar] Telegram xabarlarini o‘zimiz yuboramiz
Haqiqiy Telegram o‘rniga webhook'ga `curl` yuboramiz (do‘kon `demo-conn-1` ulanishiga bog‘langan). Inbox ochiq tursin. Har xabarda `update_id` va `message_id` ni oshiring.
```bash
send() { curl -s -X POST http://localhost:3000/webhooks/telegram \
  -H 'Content-Type: application/json' -H 'X-Telegram-Bot-Api-Secret-Token: change-me-please' \
  -d "{\"update_id\":$1,\"business_message\":{\"message_id\":$1,\"business_connection_id\":\"demo-conn-1\",\"from\":{\"id\":$2,\"first_name\":\"$3\"},\"chat\":{\"id\":555},\"date\":1766400000,\"text\":\"$4\"}}"; echo; }
# mijoz (chat 555, from 555):
send 2001 555 Ali "Salom, Praga tort bormi? Narxi qancha?"
```
**Kutilgan (Suhbatlar):** yangi suhbat "Ali" jonli paydo bo‘ladi, taxminan 3–10 soniyada AI javobi ("AI" belgisi bilan). Javob Telegram'ga yetib bormaydi (bot tokeni yo‘q), dashboard'da "yuborilmadi" ko‘rinishi normal.

Keyingi xabarlar (ketma-ket):
```bash
send 2002 555 Ali "Velosiped bormi?"
send 2003 555 Ali "Medovik tort narxi?"
send 2004 555 Ali "Buyurtma bermoqchiman. Ismim Ali, raqamim 90 123 45 67, Praga tort"
```
**Kutilgan:** 2004 dan keyin **Buyurtmalar** sahifasida yangi lead (Ali, +998901234567); Inbox'da AI tasdiqlovchi javob yozadi.

**Ega telefondan yozadi** (from.id chat.id'dan farq qiladi):
```bash
curl -s -X POST http://localhost:3000/webhooks/telegram -H 'Content-Type: application/json' -H 'X-Telegram-Bot-Api-Secret-Token: change-me-please' \
  -d '{"update_id":2005,"business_message":{"message_id":2005,"business_connection_id":"demo-conn-1","from":{"id":999},"chat":{"id":555},"date":1766400100,"text":"Assalomu alaykum, men egasiman"}}'
send 2006 555 Ali "Rahmat, ertaga olaman"
```
**Kutilgan:** eganing xabari Inbox'da "Operator (telefondan)" belgisi bilan chiqadi, suhbat rejimi **Operator**ga o‘tadi, 2006 ga **AI javob bermaydi**. Rejimni "AI"ga qaytarsangiz, keyingi xabarga yana AI javob beradi.

## 11. [5-band] Talab sahifasi
**Talab** sahifasini oching (30 kun). **Kutilgan:**
- Voronka: so‘radi 1 mijoz → lead 1 → sotib oldi 0.
- "Eng ko‘p so‘ralgan": Praga tort, Medovik tort (har biri 1).
- "Katalogda yo‘q, lekin so‘ralgan": velosiped.
- "Tugagan, lekin so‘ralgan": Napoleon tort chiqishi uchun mijoz uni so‘rashi kerak: `send 2007 555 Ali "Napoleon tort bormi?"` (AI aytadi, so‘ng sahifani yangilang).
Bazada tekshirish: `docker compose exec postgres psql -U chatmanager -c "select query, matched, was_available from product_interest_events order by created_at"`.

## 12. [6-band] Boshqaruv
**Boshqaruv** sahifasi, "Bugun" va "7 kun". **Kutilgan:**
- Yangi lead'lar 1; Suhbatlar 1; "AI o‘zi hal qildi" 0% (egа aralashdi, suhbat odamga o‘tgan).
- "Ish vaqtidan tashqari": "AI sozlamalarida ish vaqtini ‘9-18’ ko‘rinishida yozing" deydi. **AI sozlamalari**da ish vaqtini `9-18` qilib saqlang, qaytib kelsangiz soni ko‘rinadi (kechqurun/tunda yuborilgan xabarlar sanaladi).
- "Yangi lead’lar" ro‘yxatida Ali: **Buyurtma bo‘ldi** → summa `250000` → **Saqlash**. **Kutilgan:** Buyurtmalar kartasida "1 · 250 000 so‘m", lead→buyurtma 100%, Buyurtmalar sahifasida lead "Sotildi". Talab voronkasida "Sotib oldi" 1.
- Noto‘g‘ri summa (`abc`) → "Summani raqam bilan kiriting".
- Top 5 mahsulot va So‘nggi suhbatlar to‘ldirilgan.

## 13. [7-band] Tarif va trial
1. Boshqaruv tepasida: "Tarif: Sinov: 14 kun qoldi".
2. Trialni tugatamiz:
```bash
docker compose exec postgres psql -U chatmanager -c "update tenants set trial_ends_at = now() - interval '1 minute' where slug = 'demo'"
```
3. Sahifani yangilang. **Kutilgan:** hamma sahifada qizil banner "Sinov muddati tugadi. AI mijozlarga javob bermayapti...".
4. `send 2008 555 Ali "Salom"` (suhbat AI rejimida bo‘lishi kerak, kerak bo‘lsa rejimni AI ga qaytaring). **Kutilgan:** AI javob **bermaydi**, worker logida `subscription is not active`. Egaga Telegram ogohlantirishi bir marta tayyorlanadi (bot tokeni bo‘lmasa yuborilmaydi: `select kind, status from owner_notifications` da `subscription` qatori).
5. "To‘landi" belgilash:
```bash
export MIGRATION_DATABASE_URL=postgres://chatmanager:chatmanager@localhost:5432/chatmanager
pnpm --filter @chatmanager/api admin:plan -- paid demo 30
pnpm --filter @chatmanager/api admin:plan -- status demo
```
   **Kutilgan:** `plan=basic, paid, 30 days left`. Sahifani yangilang: banner yo‘q, "Tarif: Asosiy tarif: 30 kun qoldi", va yangi xabarga AI yana javob beradi.

## 14. [8-band] Til
`/login` (chiqib) da **Рус** ni bosing. **Kutilgan:** forma ruscha; yangilasangiz ham ruscha qoladi. Kirgach menyu, Suhbatlar, Buyurtmalar, Boshqaruv, Talab, Jamoa, Sozlash ruscha. Mahsulotlar, Mijozlar, Kampaniyalar, Bilim bazasi, AI sozlamalari hali o‘zbekcha (ma’lum). **O‘z** bilan qaytaring. Ruscha matnlar tabiiy chiqqanmi, qarab bering.

---

## B qism: haqiqiy Telegram (Premium akkaunt va yangi bot kerak)
Avval **yangi bot** oching (eski token revoke qilingan bo‘lsin), BotFather → Bot Settings → **Business Mode**. Keyin `apps/api/.env` ga:
```
TELEGRAM_BOT_TOKEN=<yangi token>
TELEGRAM_BOT_USERNAME=<bot username, @ siz>
```
Tunnel: `cloudflared tunnel --url http://localhost:3000`, so‘ng:
```bash
pnpm --filter @chatmanager/api telegram:webhook set https://<tunnel-manzili>
pnpm --filter @chatmanager/api telegram:doctor     # hammasi ✅ bo‘lishi kerak
```
API va worker'ni qayta ishga tushiring.

## 15. [1, 2-band] Ro‘yxatdan o‘tish, parolni tiklash va Telegram Business
Batafsil: **`docs/TELEGRAM_BUSINESS_TEST_UZ.md`** (2–4 bo‘limlar). Qisqasi:
1. Chiqing, `/signup`: telefon → "Telegram’da ochish" → botda "Telefon raqamini yuborish" → 6 xonali kod → do‘kon nomi, ism, parol. **Kutilgan:** `/setup` ochiladi (yangi do‘kon, trial 14 kun).
2. Wizard 1-qadam: "Ulash havolasini olish" → botda **Start** → qadam ✅ (4 soniyada).
3. Wizard 2-qadam: Telegram → Sozlamalar → Telegram Business → Chatbotlar → botni qo‘shing ("Xabarlarga javob berish" ruxsati) → bot "Telegram Business ulandi ✅" deydi, qadam ✅.
4. `/forgot`: telefon → Telegram kodi → yangi parol → eski parol endi ishlamaydi, yangisi ishlaydi.
5. Haqiqiy zanjir (mijoz akkaunti → AI javobi → lead → egaga xabar → ega telefondan yozadi → AI to‘xtaydi): TELEGRAM_BUSINESS_TEST_UZ.md 4-bo‘lim jadvali.

## 16. [1-band] Operator sifatida kirish
1. Egа sifatida **Jamoa** → Rol: Operator → **Havola yaratish** → havolani boshqa brauzerda (yoki inkognito) oching.
2. Telefon (ikkinchi odamning raqami) → Telegram kodi → ism va parol → **Jamoaga qo‘shilish**.
3. **Kutilgan:** operator menyusida faqat Suhbatlar, Buyurtmalar, Mijozlar, Mahsulotlar. `/team` yoki `/agent` ni qo‘lda ochsa, "Bu bo‘lim faqat do‘kon egasi uchun."
4. Operator Inbox'dan javob yozsa, xabar ostida uning ismi ko‘rinadi.
5. Egа **Jamoa**dan operatorni o‘chirsa, operator sahifasi darrov chiqib ketadi (jonli ulanish uziladi).

---

## Nimani menga yuborish kerak
- Qaysi qadam (raqami), nima kutgandingiz, nima bo‘ldi.
- Brauzer ekrani (skrinshot) va **API** hamda **worker** tablaridagi oxirgi 20–30 qator log.
- B qismda: `telegram:doctor` natijasi. **Token va webhook secret'ni hech qachon yubormang.**

## Avtomatik testlarni o‘zingiz ishga tushirish
```bash
pnpm --filter @chatmanager/web test        # dashboard testlari (Docker kerak emas)
# API testlari bazani talab qiladi (alohida test bazasi), ularni men ishga tushiraman.
```

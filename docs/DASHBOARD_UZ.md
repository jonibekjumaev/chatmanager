# Boshqaruv sahifasi

Faqat ega ko‘radi (`/dashboard`, menyuda birinchi). Davr: **Bugun / 7 kun / 30 kun**. Kunlar Toshkent vaqti bo‘yicha (UTC+5), "bugun" = soat 00:00 dan. O‘zgarish foizi oldingi shunday uzunlikdagi davr bilan solishtiriladi.

| Karta | Ta’rif |
|---|---|
| Yangi lead’lar | davrda yaratilgan lead’lar |
| Suhbatlar | davrda mijoz yozgan suhbatlar soni |
| AI o‘zi hal qildi | mijoz yozgan suhbatlar ichida: davrda handoff bo‘lmagan va operator/ega (dashboard yoki telefondan) yozmagan suhbatlar ulushi |
| Ish vaqtidan tashqari | mijozning ish vaqtidan tashqari kelgan xabarlari. Ish vaqti **AI sozlamalarida "9-18"** yoki "09:00-18:00" ko‘rinishida yozilgan bo‘lishi kerak, aks holda karta shuni so‘raydi |
| Buyurtmalar | davrdagi bajarilgan buyurtmalar, summasi va lead → buyurtma konversiyasi (davrda yaratilgan lead’lardan nechtasi buyurtma bo‘ldi) |
| Lead’ga aylanish | suhbatlarning qancha foizi lead beradi: AI o‘zi hal qilganlari va odam qo‘shilganlari alohida |

Qolgan bo‘limlar: kunlar bo‘yicha suhbatlar (Telegram/Instagram), yangi lead’lar (**Buyurtma bo‘ldi** tugmasi: summani kiriting, buyurtma yaratiladi va lead "Sotildi" bo‘ladi), top 5 mahsulot, katalogda yo‘q va tugagan lekin so‘ralganlar, so‘nggi suhbatlar (handoff sababi bilan).

## Qanday tekshirasiz
1. Do‘kon egasi bilan kiring, `/dashboard` ochiladi (bosh sahifa ham shu yerga olib keladi).
2. AI sozlamalarida ish vaqtini `9-18` qiling. Mijoz akkauntidan soat 18 dan keyin yozing: "Ish vaqtidan tashqari" ortadi.
3. Mijoz ism va raqam bersa, "Yangi lead’lar" da chiqadi. **Buyurtma bo‘ldi** → summa → Buyurtmalar kartasida summa va konversiya yangilanadi.
4. Operator sifatida telefondan bitta suhbatga yozing: "AI o‘zi hal qildi" foizi kamayadi, "odam qo‘shilgan" qatori to‘ladi.

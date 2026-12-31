# Til: o‘zbekcha (asosiy) va ruscha

Sahifa pastida/menyuda **O‘z | Рус** tugmalari. Tanlov brauzerda saqlanadi (`cm-lang`), `<html lang>` o‘zgaradi, sana va summa formati tilga mos. Birinchi kirishda har doim o‘zbekcha.

## Qanday ishlaydi
Kodda matn `t('o‘zbekcha matn')` ko‘rinishida yoziladi, **o‘zbekcha matnning o‘zi kalit**. Ruscha tarjima `apps/web/src/i18n/ru.ts` da. Tarjimasi yo‘q matn o‘zbekcha qoladi (sahifa buzilmaydi). O‘zgaruvchilar `{n}` ko‘rinishida: `t('Sinov: {n} kun qoldi', { n: 3 })`.

Yangi matn qo‘shsangiz: kodda `t('...')` qiling va `ru.ts` ga tarjimasini yozing. `test/i18n.test.tsx` har bir `t('...')` ning ruscha tarjimasi borligini va `{o‘zgaruvchi}lar` saqlanganini tekshiradi, yetishmasa test qizil.

## Hozir tarjima qilingan ekranlar
Kirish, ro‘yxatdan o‘tish, parolni tiklash, taklif sahifasi, yon menyu va bannerlar, Suhbatlar, Buyurtmalar, Boshqaruv, Talab, Jamoa, Sozlash (wizard), tarif ko‘rsatkichlari.

## Hali tarjima qilinmagan (o‘zbekcha qoladi)
Mahsulotlar (va Excel import), Mijozlar, Kampaniyalar, Bilim bazasi, AI sozlamalari (shu jumladan Playground va bildirishnomalar). Server xabarlari (API xatolari) va AI/Telegram'dagi matnlar ham hali bir tilda.

## Qanday tekshirasiz
1. `/login` da **Рус** ni bosing: forma ruscha bo‘ladi, sahifani yangilasangiz ham ruscha qoladi.
2. Kirgach menyu, Suhbatlar, Buyurtmalar, Boshqaruv, Talab, Jamoa ruscha. Yon menyu pastida tilni qaytarish mumkin.
3. Mahsulotlar/Mijozlar/Kampaniyalar/Bilim bazasi/AI sozlamalari hozircha o‘zbekcha.

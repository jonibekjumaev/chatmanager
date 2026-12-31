# Tarif va trial (to‘lov provayderisiz)

Har do‘kon: `plan` (`trial` | `basic` | `pro`), `trial_ends_at`, `paid_until`. Yangi do‘kon 14 kunlik trial bilan boshlanadi.

**Qoida** (`src/subscription/subscription.ts`): trial `trial_ends_at` gacha, `basic`/`pro` `paid_until` gacha ishlaydi. Muddat tugasa:
- AI mijozlarga **javob bermaydi** (suhbat AI rejimida qoladi, to‘lovdan keyin AI o‘zi davom etadi);
- egaga Telegram'da **bir marta** ogohlantirish boradi (har muddat tugashi uchun bittadan, mijoz yozganda takrorlanmaydi);
- ma’lumotlar o‘chmaydi, ega suhbatlarga o‘zi javob bera oladi (dashboard yoki telefondan);
- dashboard'da qizil ogohlantirish chiqadi. Oxirgi 3 kunda ham ogohlantirish chiqadi.

## "To‘landi" ni belgilash (siz, administrator)
```bash
export MIGRATION_DATABASE_URL=postgres://...owner...
pnpm --filter @chatmanager/api admin:plan -- status <slug>
pnpm --filter @chatmanager/api admin:plan -- paid <slug> <kun> [basic|pro]   # kun qo‘shadi; davr hali tugamagan bo‘lsa uning oxiridan
pnpm --filter @chatmanager/api admin:plan -- trial <slug> <kun>              # trialni "hozirdan <kun> kun" ga qo‘yadi
```
Skript natijani yozadi, masalan: `Termiz Tort (termiz-tort): plan=basic, paid, 30 days left, ends 2027-02-01 12:00 UTC`.

## Oylik AI token limiti
Do‘konning o‘z limiti (`tenants.monthly_token_limit`) bo‘lsa, shu ishlaydi. Bo‘lmasa tarifdan: `trial` va `basic` = `AI_MONTHLY_TOKEN_LIMIT` (hozir 3 000 000), `pro` = 3 baravar. **Bu raqamlar taxmin**, pilotdagi haqiqiy xarajatga qarab o‘zgartiriladi (`planTokenLimit`).

## Qanday tekshirasiz
1. `pnpm --filter @chatmanager/api db:migrate` (migration `0020`).
2. Dashboard → Boshqaruv: "Tarif: Sinov: 14 kun qoldi".
3. `admin:plan -- trial <slug> 1`, so‘ng bazada `update tenants set trial_ends_at = now() - interval '1 minute'`. Mijoz akkauntidan yozing: AI javob bermaydi, egaga bitta ogohlantirish keladi, dashboard'da qizil banner.
4. `admin:plan -- paid <slug> 30`: banner yo‘qoladi, keyingi xabarga AI yana javob beradi.

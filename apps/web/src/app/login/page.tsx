'use client';

import { LogoMark } from '@/features/ui/Icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { login, selectShop } from '@/features/auth/authSlice';
import { normalizePhone, PHONE_ERROR } from '@/features/auth/phone';
import type { ShopChoice } from '@/lib/types';
import { LanguageSwitch, useT } from '@/i18n';
import { useAppDispatch, useAppSelector } from '@/store';

export default function LoginPage() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const t = useT();
  const { hydrated, token } = useAppSelector((s) => s.auth);
  const [form, setForm] = useState({ phone: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<ShopChoice | null>(null);

  useEffect(() => {
    if (hydrated && token) router.replace('/inbox');
  }, [hydrated, token, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const phone = normalizePhone(form.phone);
    if (!phone) return setError(PHONE_ERROR);
    setBusy(true);
    setError(null);
    const r = await dispatch(login({ phone, password: form.password }));
    if (login.rejected.match(r)) {
      // The API says the same thing for a wrong phone or password on purpose.
      setError(r.error.message === 'Invalid credentials' ? 'Telefon yoki parol noto‘g‘ri' : (r.error.message ?? 'Kirib bo‘lmadi'));
    } else if (login.fulfilled.match(r) && 'status' in r.payload) {
      setChoice(r.payload);
    }
    setBusy(false);
  }

  async function choose(membershipId: string) {
    if (!choice || busy) return;
    setBusy(true);
    setError(null);
    const r = await dispatch(selectShop({ selectionToken: choice.selectionToken, membershipId }));
    if (selectShop.rejected.match(r)) {
      setError('Vaqt tugadi. Qaytadan kiring.');
      setChoice(null);
    }
    setBusy(false);
  }

  if (choice) {
    return (
      <main className="login">
        <section className="card" aria-labelledby="choose-title">
          <LogoMark />
          <h1 id="choose-title">{t('Qaysi do‘kon?')}</h1>
          <p className="muted">{t('Siz bir nechta do‘konda ishlaysiz. Birini tanlang.')}</p>
          <ul className="shop-choices">
            {choice.shops.map((s) => (
              <li key={s.membershipId}>
                <button disabled={busy} onClick={() => choose(s.membershipId)}>
                  {s.name} <span className="muted small">· {s.role === 'owner' ? t('ega') : t('operator')}</span>
                </button>
              </li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="error">
              {t(error)}
            </p>
          )}
        </section>
      </main>
    );
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <main className="login">
      <form className="card" onSubmit={submit} aria-labelledby="login-title">
        <LogoMark />
        <h1 id="login-title">Chat Manager</h1>
        <p className="muted">{t('Do‘kon boshqaruv paneli')}</p>
        <label>
          {t('Telefon raqam')}
          <input value={form.phone} onChange={set('phone')} autoComplete="tel" inputMode="tel" required placeholder="+998 90 123 45 67" />
        </label>
        <label>
          {t('Parol')}
          <input type="password" value={form.password} onChange={set('password')} autoComplete="current-password" required />
        </label>
        {error && (
          <p role="alert" className="error">
            {t(error)}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? t('Kirilmoqda…') : t('Kirish')}
        </button>
        <p className="small">
          <Link href="/forgot">{t('Parolni unutdingizmi?')}</Link> · <Link href="/signup">{t('Do‘kon yaratish')}</Link>
        </p>
        <p className="small">
          <LanguageSwitch />
        </p>
      </form>
    </main>
  );
}

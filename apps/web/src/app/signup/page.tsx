'use client';

import { LogoMark } from '@/features/ui/Icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { authenticate } from '@/features/auth/authSlice';
import { apiPost, errMessage } from '@/features/auth/authCalls';
import { PhoneForm } from '@/features/auth/PhoneForm';
import { TelegramStep } from '@/features/auth/TelegramStep';
import { LanguageSwitch, useT } from '@/i18n';
import type { PhoneSession } from '@/lib/types';
import { useAppDispatch, useAppSelector } from '@/store';

/** Self-serve sign-up: phone (verified in Telegram) -> shop name, your name, password -> you are in. */
export default function SignupPage() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const t = useT();
  const { hydrated, token } = useAppSelector((s) => s.auth);
  const [session, setSession] = useState<PhoneSession | null>(null);
  const [form, setForm] = useState({ code: '', shopName: '', name: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A new shop goes straight into the setup checklist; someone who is merely logged in goes to the inbox.
  useEffect(() => {
    if (hydrated && token) router.replace(busy ? '/setup' : '/inbox');
  }, [hydrated, token, busy, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !session) return;
    if (form.password.length < 8) return setError('Parol kamida 8 ta belgidan iborat bo‘lsin');
    setBusy(true);
    setError(null);
    const r = await dispatch(authenticate({ path: '/auth/signup', body: { sessionId: session.sessionId, ...form, code: form.code.trim() } }));
    if (authenticate.rejected.match(r)) {
      setError(r.error.message ?? 'Xatolik');
      setBusy(false);
    }
  }
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <main className="login">
      <section className="card" aria-labelledby="signup-title">
        <LogoMark />
        <h1 id="signup-title">{t('Do‘kon yaratish')}</h1>
        {!session ? (
          <PhoneForm
            lead="Telefon raqamingizni Telegram orqali tasdiqlaymiz."
            start={async (phone) => (await dispatch(apiPost({ path: '/auth/signup/start', body: { phone } })).unwrap()) as PhoneSession}
            onSession={setSession}
          />
        ) : (
          <form onSubmit={submit} className="stack">
            <TelegramStep session={session} />
            <label>
              {t('Telegram’dagi kod')}
              <input value={form.code} onChange={set('code')} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
            </label>
            <label>
              {t('Do‘kon nomi')}
              <input value={form.shopName} onChange={set('shopName')} required minLength={2} maxLength={80} />
            </label>
            <label>
              {t('Ismingiz')}
              <input value={form.name} onChange={set('name')} autoComplete="name" required minLength={2} maxLength={80} />
            </label>
            <label>
              {t('Parol (kamida 8 ta belgi)')}
              <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" required minLength={8} />
            </label>
            {error && (
              <p role="alert" className="error">
                {t(error)}
              </p>
            )}
            <button type="submit" disabled={busy}>
              {busy ? t('Yaratilmoqda…') : t('Do‘konni yaratish')}
            </button>
          </form>
        )}
        <p className="small">
          {t('Akkauntingiz bormi?')} <Link href="/login">{t('Kirish')}</Link>
        </p>
        <p className="small">
          <LanguageSwitch />
        </p>
      </section>
    </main>
  );
}

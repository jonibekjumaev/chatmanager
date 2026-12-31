'use client';

import { LogoMark } from '@/features/ui/Icons';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { apiPost, errMessage } from '@/features/auth/authCalls';
import { PhoneForm } from '@/features/auth/PhoneForm';
import { TelegramStep } from '@/features/auth/TelegramStep';
import { LanguageSwitch, useT } from '@/i18n';
import type { PhoneSession } from '@/lib/types';
import { useAppDispatch } from '@/store';

/** Forgot password: same Telegram code as sign-up, then a new password. */
export default function ForgotPage() {
  const dispatch = useAppDispatch();
  const t = useT();
  const [session, setSession] = useState<PhoneSession | null>(null);
  const [form, setForm] = useState({ code: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !session) return;
    if (form.password.length < 8) return setError('Parol kamida 8 ta belgidan iborat bo‘lsin');
    setBusy(true);
    setError(null);
    try {
      await dispatch(apiPost({ path: '/auth/password-reset', body: { sessionId: session.sessionId, code: form.code.trim(), password: form.password } })).unwrap();
      setDone(true);
    } catch (err) {
      setError(errMessage(err));
    }
    setBusy(false);
  }

  return (
    <main className="login">
      <section className="card" aria-labelledby="forgot-title">
        <LogoMark />
        <h1 id="forgot-title">{t('Parolni tiklash')}</h1>
        {done ? (
          <>
            <p role="status">{t('Parol yangilandi. Boshqa qurilmalardagi sessiyalar tugatildi.')}</p>
            <Link className="btn" href="/login">
              {t('Kirish')}
            </Link>
          </>
        ) : !session ? (
          <PhoneForm
            lead="Ro‘yxatdan o‘tgan telefon raqamingizni yozing. Kodni Telegram bot yuboradi."
            start={async (phone) => (await dispatch(apiPost({ path: '/auth/password-reset/start', body: { phone } })).unwrap()) as PhoneSession}
            onSession={setSession}
          />
        ) : (
          <form onSubmit={submit} className="stack">
            <TelegramStep session={session} />
            <label>
              {t('Telegram’dagi kod')}
              <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
            </label>
            <label>
              {t('Yangi parol (kamida 8 ta belgi)')}
              <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" required minLength={8} />
            </label>
            {error && (
              <p role="alert" className="error">
                {t(error)}
              </p>
            )}
            <button type="submit" disabled={busy}>
              {busy ? t('Saqlanmoqda…') : t('Parolni almashtirish')}
            </button>
          </form>
        )}
        <p className="small">
          <Link href="/login">{t('Kirishga qaytish')}</Link>
        </p>
        <p className="small">
          <LanguageSwitch />
        </p>
      </section>
    </main>
  );
}

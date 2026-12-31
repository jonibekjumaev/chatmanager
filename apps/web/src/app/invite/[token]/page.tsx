'use client';

import { LogoMark } from '@/features/ui/Icons';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { authenticate } from '@/features/auth/authSlice';
import { apiGet, apiPost } from '@/features/auth/authCalls';
import { PhoneForm } from '@/features/auth/PhoneForm';
import { TelegramStep } from '@/features/auth/TelegramStep';
import { LanguageSwitch, useT } from '@/i18n';
import type { InvitePreview, PhoneSession } from '@/lib/types';
import { useAppDispatch, useAppSelector } from '@/store';

/** Opened from the link an owner sends to a new team member. */
export default function InvitePage() {
  const { token: linkToken } = useParams<{ token: string }>();
  const dispatch = useAppDispatch();
  const router = useRouter();
  const t = useT();
  const { hydrated, token } = useAppSelector((s) => s.auth);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [session, setSession] = useState<PhoneSession | null>(null);
  const [form, setForm] = useState({ code: '', name: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dispatch(apiGet({ path: `/auth/invite/${linkToken}` }))
      .unwrap()
      .then((p) => setPreview(p as InvitePreview))
      .catch((e: { message?: string }) => setBroken(e.message ?? 'Havola yaroqsiz'));
  }, [dispatch, linkToken]);

  useEffect(() => {
    if (hydrated && token && !busy) router.replace('/inbox');
  }, [hydrated, token, busy, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !session) return;
    setBusy(true);
    setError(null);
    const body = {
      token: linkToken,
      sessionId: session.sessionId,
      code: form.code.trim(),
      ...(form.name.trim() ? { name: form.name.trim() } : {}),
      ...(form.password ? { password: form.password } : {}),
    };
    const r = await dispatch(authenticate({ path: '/auth/invite/accept', body }));
    if (authenticate.rejected.match(r)) {
      setError(r.error.message ?? 'Xatolik');
      setBusy(false);
    }
  }
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  // the shop name stays bold: split the translated sentence around its {shop} placeholder
  const sentence = t('Sizni {shop} do‘koniga {role} sifatida taklif qilishdi.', { role: preview?.role === 'owner' ? t('ega') : t('operator') }).split('{shop}');

  return (
    <main className="login">
      <section className="card" aria-labelledby="invite-title">
        <LogoMark />
        <h1 id="invite-title">{t('Jamoaga taklif')}</h1>
        {broken ? (
          <>
            <p role="alert" className="error">
              {t(broken)}
            </p>
            <Link href="/login">{t('Kirish')}</Link>
          </>
        ) : !preview ? (
          <p className="muted">{t('Yuklanmoqda…')}</p>
        ) : (
          <>
            <p>
              {sentence[0]}<strong>{preview.shopName}</strong>{sentence[1]}
            </p>
            {!session ? (
              <PhoneForm
                lead="Telefon raqamingizni Telegram orqali tasdiqlaymiz."
                start={async (phone) => (await dispatch(apiPost({ path: '/auth/invite/start', body: { token: linkToken, phone } })).unwrap()) as PhoneSession}
                onSession={setSession}
              />
            ) : (
              <form onSubmit={submit} className="stack">
                <TelegramStep session={session} />
                <label>
                  {t('Telegram’dagi kod')}
                  <input value={form.code} onChange={set('code')} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
                </label>
                <p className="muted small">{t('Akkauntingiz bo‘lsa, ism va parolni bo‘sh qoldiring: o‘z parolingiz bilan kirasiz.')}</p>
                <label>
                  {t('Ismingiz')}
                  <input value={form.name} onChange={set('name')} autoComplete="name" maxLength={80} />
                </label>
                <label>
                  {t('Parol (kamida 8 ta belgi)')}
                  <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={8} />
                </label>
                {error && (
                  <p role="alert" className="error">
                    {t(error)}
                  </p>
                )}
                <button type="submit" disabled={busy}>
                  {busy ? t('Qo‘shilmoqda…') : t('Jamoaga qo‘shilish')}
                </button>
              </form>
            )}
          </>
        )}
        <p className="small">
          <LanguageSwitch />
        </p>
      </section>
    </main>
  );
}

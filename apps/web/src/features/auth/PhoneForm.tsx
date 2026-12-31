'use client';

import { useState, type FormEvent } from 'react';
import { useT } from '@/i18n';
import type { PhoneSession } from '@/lib/types';
import { normalizePhone, PHONE_ERROR } from './phone';
import { errMessage } from './authCalls';

/**
 * Step 1 of sign-up, forgot password and invitations: type the phone, get the Telegram link.
 * `start` is the API call that creates the verification session.
 */
export function PhoneForm({
  start,
  onSession,
  lead,
}: {
  start: (phone: string) => Promise<PhoneSession>;
  onSession: (s: PhoneSession, phone: string) => void;
  lead?: string;
}) {
  const t = useT();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const p = normalizePhone(phone);
    if (!p) return setError(PHONE_ERROR);
    setBusy(true);
    setError(null);
    try {
      onSession(await start(p), p);
    } catch (err) {
      setError(errMessage(err));
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="stack">
      {lead && <p className="muted">{t(lead)}</p>}
      <label>
        {t('Telefon raqam')}
        <input value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" inputMode="tel" required placeholder="+998 90 123 45 67" />
      </label>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? t('Yuborilmoqda…') : t('Davom etish')}
      </button>
    </form>
  );
}

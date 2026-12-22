'use client';

import { LogoMark } from '@/features/ui/Icons';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { login } from '@/features/auth/authSlice';
import { useAppDispatch, useAppSelector } from '@/store';

export default function LoginPage() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const { hydrated, token } = useAppSelector((s) => s.auth);
  const [form, setForm] = useState({ shop: '', login: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (hydrated && token) router.replace('/inbox');
  }, [hydrated, token, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await dispatch(login({ shop: form.shop.trim(), login: form.login.trim(), password: form.password }));
    if (login.rejected.match(r)) {
      // The API says the same thing for a wrong shop, user or password on purpose.
      setError(r.error.message ?? 'Kirib bo‘lmadi');
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <main className="login">
      <form className="card" onSubmit={submit} aria-labelledby="login-title">
        <LogoMark />
        <h1 id="login-title">Chat Manager</h1>
        <p className="muted">Do‘kon boshqaruv paneli</p>
        <label>
          Do‘kon
          <input value={form.shop} onChange={set('shop')} autoComplete="organization" required placeholder="masalan: termiz-tort" />
        </label>
        <label>
          Login
          <input value={form.login} onChange={set('login')} autoComplete="username" required />
        </label>
        <label>
          Parol
          <input type="password" value={form.password} onChange={set('password')} autoComplete="current-password" required />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Kirilmoqda…' : 'Kirish'}
        </button>
      </form>
    </main>
  );
}

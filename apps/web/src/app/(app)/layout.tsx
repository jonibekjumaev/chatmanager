'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { logout } from '@/features/auth/authSlice';
import { Toasts } from '@/features/ui/Toasts';
import { useRealtime } from '@/features/inbox/useRealtime';
import { useAppDispatch, useAppSelector } from '@/store';

const NAV: { href: string; label: string; soon?: boolean }[] = [
  { href: '/inbox', label: 'Suhbatlar' },
  { href: '/leads', label: 'Buyurtmalar' },
  { href: '/customers', label: 'Mijozlar' },
  { href: '/campaigns', label: 'Kampaniyalar' },
  { href: '/products', label: 'Mahsulotlar' },
  { href: '/knowledge', label: 'Bilim bazasi' },
  { href: '/agent', label: 'AI sozlamalari' },
];

/** Everything behind login. Without a valid session the user is sent to /login. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const path = usePathname();
  const { hydrated, token, user } = useAppSelector((s) => s.auth);
  const connection = useAppSelector((s) => s.inbox.connection);
  useRealtime();

  useEffect(() => {
    if (hydrated && !token) router.replace('/login');
  }, [hydrated, token, router]);

  if (!hydrated || !token) return <p className="center-note">Yuklanmoqda…</p>;

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Asosiy menyu">
        <strong className="brand">Chat Manager</strong>
        <ul>
          {NAV.map((n) => (
            <li key={n.href}>
              {n.soon ? (
                <span className="nav-item disabled" title="Tez orada">
                  {n.label}
                </span>
              ) : (
                <Link href={n.href} className={`nav-item${path.startsWith(n.href) ? ' active' : ''}`}>
                  {n.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          <span className={`dot ${connection}`} title={connection} aria-hidden />
          <span className="muted small">{user?.name}</span>
          <button className="link" onClick={() => dispatch(logout())}>
            Chiqish
          </button>
        </div>
      </nav>
      <div className="content">
        {connection === 'offline' && (
          <div role="status" className="banner">
            Aloqa uzildi. Qayta ulanmoqda… Yangi xabarlar ulangandan keyin yuklanadi.
          </div>
        )}
        {children}
      </div>
      <Toasts />
    </div>
  );
}

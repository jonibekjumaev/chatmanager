'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { LanguageSwitch, useT } from '@/i18n';
import { logout } from '@/features/auth/authSlice';
import { Toasts } from '@/features/ui/Toasts';
import { SubscriptionBanner } from '@/features/subscription/SubscriptionBanner';
import { useGetOnboardingQuery, useSetDismissedMutation } from '@/features/onboarding/onboardingApi';
import { useRealtime } from '@/features/inbox/useRealtime';
import { Avatar, Icon, LogoMark } from '@/features/ui/Icons';
import { useAppDispatch, useAppSelector } from '@/store';

const NAV: { href: string; label: string; icon: string; soon?: boolean; ownerOnly?: boolean }[] = [
  { href: '/setup', label: 'Sozlash', icon: 'spark', ownerOnly: true },
  { href: '/dashboard', label: 'Boshqaruv', icon: 'spark', ownerOnly: true },
  { href: '/inbox', label: 'Suhbatlar', icon: 'inbox' },
  { href: '/leads', label: 'Buyurtmalar', icon: 'leads' },
  { href: '/customers', label: 'Mijozlar', icon: 'customers' },
  { href: '/campaigns', label: 'Kampaniyalar', icon: 'campaigns', ownerOnly: true },
  { href: '/products', label: 'Mahsulotlar', icon: 'products' },
  { href: '/demand', label: 'Talab', icon: 'spark', ownerOnly: true },
  { href: '/knowledge', label: 'Bilim bazasi', icon: 'knowledge', ownerOnly: true },
  { href: '/agent', label: 'AI sozlamalari', icon: 'agent', ownerOnly: true },
  { href: '/team', label: 'Jamoa', icon: 'team', ownerOnly: true },
];

/** Everything behind login. Without a valid session the user is sent to /login. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const t = useT();
  const path = usePathname();
  const { hydrated, token, user } = useAppSelector((s) => s.auth);
  const connection = useAppSelector((s) => s.inbox.connection);
  useRealtime();
  const isOwnerRole = user?.role === 'owner';
  // skip: operators may not call /onboarding (403), and nobody without a session should
  const onboarding = useGetOnboardingQuery(undefined, { skip: !token || !isOwnerRole });
  const [dismiss] = useSetDismissedMutation();

  useEffect(() => {
    if (hydrated && !token) router.replace('/login');
  }, [hydrated, token, router]);

  if (!hydrated || !token) return <p className="center-note">{t('Yuklanmoqda…')}</p>;

  // Operators work in Inbox, Leads, Customers and Products. The API refuses the rest anyway;
  // this just does not show them a page full of errors.
  const isOwner = user?.role === 'owner';
  const nav = NAV.filter((n) => isOwner || !n.ownerOnly);
  const blocked = !isOwner && NAV.some((n) => n.ownerOnly && path.startsWith(n.href));

  return (
    <div className="shell">
      <nav className="sidebar" aria-label={t('Asosiy menyu')}>
        <strong className="brand">
          <LogoMark />
          <span className="txt">Chat Manager</span>
        </strong>
        <ul>
          {nav.map((n) => (
            <li key={n.href}>
              {n.soon ? (
                <span className="nav-item disabled" title={t('Tez orada')}>
                  <Icon name={n.icon} />
                  <span className="txt">{t(n.label)}</span>
                </span>
              ) : (
                <Link href={n.href} className={`nav-item${path.startsWith(n.href) ? ' active' : ''}`} title={t(n.label)}>
                  <Icon name={n.icon} />
                  <span className="txt">{t(n.label)}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          <span className={`dot ${connection}`} title={connection} aria-hidden />
          {user?.name && <Avatar name={user.name} small />}
          <span className="who-name">
            <span className="small ellipsis">{user?.name}</span>
          </span>
          <LanguageSwitch className="lang-switch" />
          <button className="link" onClick={() => dispatch(logout())}>
            {t('Chiqish')}
          </button>
        </div>
      </nav>
      <div className="content">
        {connection === 'offline' && (
          <div role="status" className="banner">
            {t('Aloqa uzildi. Qayta ulanmoqda… Yangi xabarlar ulangandan keyin yuklanadi.')}
          </div>
        )}
        {isOwner && <SubscriptionBanner />}
        {isOwner && onboarding.data && !onboarding.data.dismissed && !onboarding.data.complete && !path.startsWith('/setup') && (
          <div role="status" className="banner setup-banner">
            <span>{t('Sozlash tugamagan: {done} / {total} qadam bajarildi.', { done: onboarding.data.steps.filter((s) => s.done).length, total: onboarding.data.steps.length })}</span>
            <Link href="/setup">{t('Sozlashni davom ettirish')}</Link>
            <button className="link" onClick={() => dismiss(true)}>
              {t('Keyinroq')}
            </button>
          </div>
        )}
        {blocked ? (
          <div className="page">
            <p role="alert" className="error">
              {t('Bu bo‘lim faqat do‘kon egasi uchun.')}
            </p>
          </div>
        ) : (
          children
        )}
      </div>
      <Toasts />
    </div>
  );
}

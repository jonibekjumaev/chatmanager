'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useAppSelector } from '@/store';

/** Entry point: send people to the inbox, or to login if they have no session. */
export default function Home() {
  const router = useRouter();
  const { hydrated, token } = useAppSelector((s) => s.auth);
  useEffect(() => {
    if (hydrated) router.replace(token ? '/inbox' : '/login');
  }, [hydrated, token, router]);
  return <p className="center-note">Yuklanmoqda…</p>;
}

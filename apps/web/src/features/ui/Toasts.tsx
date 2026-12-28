'use client';

import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '@/store';
import { uiActions, type Toast } from './uiSlice';

const LIFETIME_MS = 8000;

function Item({ t }: { t: Toast }) {
  const dispatch = useAppDispatch();
  useEffect(() => {
    const id = setTimeout(() => dispatch(uiActions.dismiss(t.id)), LIFETIME_MS);
    return () => clearTimeout(id);
  }, [t.id, dispatch]);
  return (
    <div className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
      <span>{t.text}</span>
      <button className="link" aria-label="Yopish" onClick={() => dispatch(uiActions.dismiss(t.id))}>
        ✕
      </button>
    </div>
  );
}

export function Toasts() {
  const toasts = useAppSelector((s) => s.ui.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <Item key={t.id} t={t} />
      ))}
    </div>
  );
}

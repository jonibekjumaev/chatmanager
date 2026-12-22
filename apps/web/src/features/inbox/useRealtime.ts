'use client';

import { useEffect } from 'react';
import { API_URL } from '@/lib/config';
import { useAppDispatch, useAppSelector, type AppDispatch, type RootState } from '@/store';
import { useStore } from 'react-redux';
import { startRealtime } from './realtime';

/** One socket per logged-in session; closes on logout. */
export function useRealtime() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const token = useAppSelector((s) => s.auth.token);

  useEffect(() => {
    if (!token) return;
    return startRealtime(API_URL, token, dispatch as AppDispatch, store.getState);
  }, [token, dispatch, store]);
}

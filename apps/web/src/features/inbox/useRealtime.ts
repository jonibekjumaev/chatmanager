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
  // Depends on being logged in, not on the token itself: a renewed token must not rebuild the socket.
  const loggedIn = useAppSelector((s) => !!s.auth.token);

  useEffect(() => {
    const t = store.getState().auth.token;
    if (!loggedIn || !t) return;
    return startRealtime(API_URL, t, dispatch as AppDispatch, store.getState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn, dispatch, store]);
}

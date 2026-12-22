import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import { authReducer, loggedOut } from '@/features/auth/authSlice';
import { inboxReducer } from '@/features/inbox/inboxSlice';
import { createApiClient, type ApiClient } from '@/lib/api';
import { API_URL } from '@/lib/config';
import type { ThunkExtra } from './types';

export function makeStore(opts: { api?: ApiClient } = {}) {
  // The api client needs the store (token, logout) and the store needs the client:
  // break the cycle with a late-bound reference.
  let store!: ReturnType<typeof build>;
  const api =
    opts.api ??
    createApiClient({
      baseUrl: API_URL,
      getToken: () => store.getState().auth.token,
      onUnauthorized: () => store.dispatch(loggedOut()),
    });
  const extra: ThunkExtra = { api };

  function build() {
    return configureStore({
      reducer: { auth: authReducer, inbox: inboxReducer },
      middleware: (gdm) => gdm({ thunk: { extraArgument: extra } }),
    });
  }
  store = build();
  return store;
}

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;

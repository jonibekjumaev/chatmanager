import { configureStore, type Middleware } from '@reduxjs/toolkit';
import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import { authReducer, loggedOut, tokensRefreshed } from '@/features/auth/authSlice';
import { inboxReducer } from '@/features/inbox/inboxSlice';
import { uiReducer } from '@/features/ui/uiSlice';
import { baseApi } from './baseApi';
import { ApiError, createApiClient, type ApiClient } from '@/lib/api';
import type { LoginResponse } from '@/lib/types';
import { API_URL } from '@/lib/config';
import type { ThunkExtra } from './types';

const resetCacheOnLogout: Middleware = (mw) => (next) => (action) => {
  const r = next(action);
  if (loggedOut.match(action)) mw.dispatch(baseApi.util.resetApiState());
  return r;
};

export function makeStore(opts: { api?: ApiClient } = {}) {
  // The api client needs the store (token, logout) and the store needs the client:
  // break the cycle with a late-bound reference.
  let store!: ReturnType<typeof build>;
  const bare = createApiClient({ baseUrl: API_URL, getToken: () => null, onUnauthorized: () => undefined });
  const api =
    opts.api ??
    createApiClient({
      baseUrl: API_URL,
      getToken: () => store.getState().auth.token,
      onUnauthorized: () => store.dispatch(loggedOut()),
      refreshSession: async () => {
        const refreshToken = store.getState().auth.refreshToken;
        if (!refreshToken) return false;
        try {
          // A client without a token: a 401 here must not look like "session expired" and recurse.
          const r = await bare.post<LoginResponse>('/auth/refresh', { refreshToken });
          store.dispatch(tokensRefreshed({ token: r.accessToken, refreshToken: r.refreshToken, expiresAt: Date.now() + r.expiresIn * 1000 }));
          return true;
        } catch (e) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 400)) return false; // refused: log in again
          throw e; // network / server trouble: keep the session, the user can retry
        }
      },
    });
  const extra: ThunkExtra = { api };

  function build() {
    return configureStore({
      reducer: { auth: authReducer, inbox: inboxReducer, ui: uiReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (gdm) =>
        gdm({ thunk: { extraArgument: extra } })
          .concat(baseApi.middleware)
          // Whoever logs in next on this browser must not see the previous shop's cached data.
          .concat(resetCacheOnLogout),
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

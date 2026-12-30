import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { AuthUser, LoginResponse, ShopChoice } from '@/lib/types';
import type { ThunkExtra } from '@/store/types';

const KEY = 'cm.auth';

export interface AuthState {
  /** false until localStorage has been read: avoids a flash of the login page on reload. */
  hydrated: boolean;
  token: string | null;
  /** Opaque, single-use; trades for a new access token when the 15-minute one expires. */
  refreshToken: string | null;
  user: AuthUser | null;
  /** epoch ms */
  expiresAt: number | null;
}

const initialState: AuthState = { hydrated: false, token: null, refreshToken: null, user: null, expiresAt: null };

interface Stored {
  token: string;
  refreshToken?: string | null;
  user: AuthUser;
  expiresAt: number;
}

/** Read the saved session. Anything missing, malformed or expired counts as "not logged in". */
export function loadSession(now = Date.now()): Stored | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<Stored>;
    if (typeof s.token !== 'string' || !s.user || typeof s.expiresAt !== 'number') return null;
    // An expired access token is fine when a refresh token can renew it.
    if (s.expiresAt <= now && typeof s.refreshToken !== 'string') return null;
    return s as Stored;
  } catch {
    return null;
  }
}

const toStored = (r: LoginResponse): Stored => ({
  token: r.accessToken,
  refreshToken: r.refreshToken,
  user: r.user,
  expiresAt: Date.now() + r.expiresIn * 1000,
});

/**
 * Phone + password. The result is either a session (stored) or, for a person who works in several
 * shops, a ShopChoice that the login page shows; nothing is saved until they choose.
 * (`{shop, login}` is the old form for accounts made without a phone.)
 */
export const login = createAsyncThunk<
  Stored | ShopChoice,
  { phone: string; password: string } | { shop: string; login: string; password: string },
  { extra: ThunkExtra }
>('auth/login', async (creds, { extra }) => {
  const r = await extra.api.post<LoginResponse | ShopChoice>('/auth/login', creds);
  return 'status' in r ? r : toStored(r);
});

export const selectShop = createAsyncThunk<Stored, { selectionToken: string; membershipId: string }, { extra: ThunkExtra }>(
  'auth/selectShop',
  async (body, { extra }) => toStored(await extra.api.post<LoginResponse>('/auth/select-shop', body)),
);

/** Sign-up and "accept invitation" both end with a ready session. */
export const authenticate = createAsyncThunk<Stored, { path: string; body: unknown }, { extra: ThunkExtra }>(
  'auth/authenticate',
  async ({ path, body }, { extra }) => toStored(await extra.api.post<LoginResponse>(path, body)),
);

/** Log out on the server too (revokes the refresh token), then locally. The server call is best effort. */
export const logout = createAsyncThunk<void, void, { state: { auth: AuthState }; extra: ThunkExtra }>(
  'auth/logout',
  async (_, { getState, dispatch, extra }) => {
    const refreshToken = getState().auth.refreshToken;
    dispatch(loggedOut());
    if (refreshToken) await extra.api.post('/auth/logout', { refreshToken }).catch(() => undefined);
  },
);

const slice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    hydrate(state, a: PayloadAction<Stored | null>) {
      state.hydrated = true;
      if (a.payload) Object.assign(state, a.payload);
    },
    tokensRefreshed(state, a: PayloadAction<{ token: string; refreshToken: string; expiresAt: number }>) {
      Object.assign(state, a.payload);
    },
    loggedOut(state) {
      state.token = null;
      state.refreshToken = null;
      state.user = null;
      state.expiresAt = null;
    },
  },
  extraReducers: (b) => {
    b.addCase(login.fulfilled, (state, a) => {
      if ('token' in a.payload) Object.assign(state, a.payload, { hydrated: true });
    });
    for (const t of [selectShop, authenticate]) {
      b.addCase(t.fulfilled, (state, a) => {
        Object.assign(state, a.payload, { hydrated: true });
      });
    }
  },
});

export const { hydrate, loggedOut, tokensRefreshed } = slice.actions;
export const authReducer = slice.reducer;
export const sessionKey = KEY;

/** Keep localStorage in step with the store. Returns the unsubscribe function. */
export function persistSession(store: {
  getState(): { auth: AuthState };
  subscribe(l: () => void): () => void;
}) {
  let last: string | null = null;
  return store.subscribe(() => {
    const { hydrated, token, refreshToken, user, expiresAt } = store.getState().auth;
    const sig = `${token}|${refreshToken}`;
    if (!hydrated || sig === last) return; // do not wipe the saved session before it was read
    last = sig;
    try {
      if (token && user && expiresAt) localStorage.setItem(KEY, JSON.stringify({ token, refreshToken, user, expiresAt }));
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode / quota: the session just will not survive a reload */
    }
  });
}

/**
 * Renew the access token. Resolves true (renewed), false (refused: log in again) and throws on
 * network trouble. Used by the realtime socket; plain requests do this inside the api client.
 */
export const refreshSession = createAsyncThunk<boolean, void, { extra: ThunkExtra }>(
  'auth/refreshSession',
  async (_, { extra }) => (extra.api.refresh ? extra.api.refresh() : false),
);

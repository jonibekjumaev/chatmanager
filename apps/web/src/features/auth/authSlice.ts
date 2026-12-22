import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { AuthUser, LoginResponse } from '@/lib/types';
import type { ThunkExtra } from '@/store/types';

const KEY = 'cm.auth';

export interface AuthState {
  /** false until localStorage has been read: avoids a flash of the login page on reload. */
  hydrated: boolean;
  token: string | null;
  user: AuthUser | null;
  /** epoch ms */
  expiresAt: number | null;
}

const initialState: AuthState = { hydrated: false, token: null, user: null, expiresAt: null };

interface Stored {
  token: string;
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
    if (s.expiresAt <= now) return null;
    return s as Stored;
  } catch {
    return null;
  }
}

export const login = createAsyncThunk<
  Stored,
  { shop: string; login: string; password: string },
  { extra: ThunkExtra }
>('auth/login', async (creds, { extra }) => {
  const r = await extra.api.post<LoginResponse>('/auth/login', creds);
  return { token: r.accessToken, user: r.user, expiresAt: Date.now() + r.expiresIn * 1000 };
});

const slice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    hydrate(state, a: PayloadAction<Stored | null>) {
      state.hydrated = true;
      if (a.payload) Object.assign(state, a.payload);
    },
    loggedOut(state) {
      state.token = null;
      state.user = null;
      state.expiresAt = null;
    },
  },
  extraReducers: (b) => {
    b.addCase(login.fulfilled, (state, a) => {
      Object.assign(state, a.payload, { hydrated: true });
    });
  },
});

export const { hydrate, loggedOut } = slice.actions;
export const authReducer = slice.reducer;
export const sessionKey = KEY;

/** Keep localStorage in step with the store. Returns the unsubscribe function. */
export function persistSession(store: {
  getState(): { auth: AuthState };
  subscribe(l: () => void): () => void;
}) {
  let last: string | null = null;
  return store.subscribe(() => {
    const { hydrated, token, user, expiresAt } = store.getState().auth;
    if (!hydrated || token === last) return; // do not wipe the saved session before it was read
    last = token;
    try {
      if (token && user && expiresAt) localStorage.setItem(KEY, JSON.stringify({ token, user, expiresAt }));
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode / quota: the session just will not survive a reload */
    }
  });
}

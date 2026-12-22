import { describe, expect, it } from 'vitest';
import { hydrate, loadSession, login, loggedOut, persistSession, sessionKey } from '@/features/auth/authSlice';
import { makeStore } from '@/store';
import { fakeApi } from './helpers';

const stored = (over = {}) => ({ token: 'T', user: { id: 'u', name: 'Ali', role: 'owner' }, expiresAt: Date.now() + 60_000, ...over });

describe('session storage', () => {
  it('loads a valid saved session', () => {
    localStorage.setItem(sessionKey, JSON.stringify(stored()));
    expect(loadSession()?.token).toBe('T');
  });
  it.each([
    ['nothing saved', null],
    ['garbage', '{not json'],
    ['missing token', JSON.stringify({ user: {}, expiresAt: Date.now() + 1000 })],
    ['expired', JSON.stringify(stored({ expiresAt: Date.now() - 1 }))],
  ])('treats %s as logged out', (_n, raw) => {
    if (raw !== null) localStorage.setItem(sessionKey, raw);
    expect(loadSession()).toBeNull();
  });
});

describe('auth store', () => {
  it('login stores the session and persists it; logout removes it', async () => {
    const { api, calls } = fakeApi({
      'POST /auth/login': () => ({ accessToken: 'JWT', expiresIn: 3600, user: { id: 'u', name: 'Ali', role: 'owner' } }),
    });
    const store = makeStore({ api });
    store.dispatch(hydrate(null));
    persistSession(store);
    await store.dispatch(login({ shop: 's', login: 'owner', password: 'pw' }));
    expect(calls[0]).toMatchObject({ path: '/auth/login', body: { shop: 's', login: 'owner', password: 'pw' } });
    expect(store.getState().auth).toMatchObject({ token: 'JWT', hydrated: true });
    expect(JSON.parse(localStorage.getItem(sessionKey)!).token).toBe('JWT');
    store.dispatch(loggedOut());
    expect(store.getState().auth.token).toBeNull();
    expect(localStorage.getItem(sessionKey)).toBeNull();
  });

  it('a failed login leaves no session and surfaces the server message', async () => {
    const { api } = fakeApi({ 'POST /auth/login': () => new Error('Invalid credentials') });
    const store = makeStore({ api });
    const r = await store.dispatch(login({ shop: 's', login: 'o', password: 'x' }));
    expect(login.rejected.match(r) && r.error.message).toBe('Invalid credentials');
    expect(store.getState().auth.token).toBeNull();
  });

  it('does not wipe a saved session before it has been read', () => {
    localStorage.setItem(sessionKey, JSON.stringify(stored()));
    const store = makeStore({ api: fakeApi({}).api });
    persistSession(store);
    store.dispatch(loggedOut()); // not hydrated yet: must not touch storage
    expect(localStorage.getItem(sessionKey)).not.toBeNull();
  });
});

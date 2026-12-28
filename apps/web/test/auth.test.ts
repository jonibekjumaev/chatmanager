import { describe, expect, it } from 'vitest';
import { hydrate, loadSession, login, loggedOut, logout, persistSession, sessionKey, tokensRefreshed } from '@/features/auth/authSlice';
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

describe('refresh token in the saved session', () => {
  it('an expired access token is still a session when a refresh token can renew it', () => {
    localStorage.setItem(sessionKey, JSON.stringify(stored({ expiresAt: Date.now() - 1, refreshToken: 'R' })));
    expect(loadSession()).toMatchObject({ token: 'T', refreshToken: 'R' });
  });

  it('login saves both tokens; refresh replaces them; logout revokes on the server and clears everything', async () => {
    const { api, calls } = fakeApi({
      'POST /auth/login': () => ({ accessToken: 'A1', refreshToken: 'R1', expiresIn: 900, user: { id: 'u', name: 'Ali', role: 'owner' } }),
      'POST /auth/logout': () => null,
    });
    const store = makeStore({ api });
    store.dispatch(hydrate(null));
    persistSession(store);
    await store.dispatch(login({ shop: 's', login: 'o', password: 'p' }));
    expect(JSON.parse(localStorage.getItem(sessionKey)!)).toMatchObject({ token: 'A1', refreshToken: 'R1' });
    store.dispatch(tokensRefreshed({ token: 'A2', refreshToken: 'R2', expiresAt: Date.now() + 900_000 }));
    expect(JSON.parse(localStorage.getItem(sessionKey)!)).toMatchObject({ token: 'A2', refreshToken: 'R2' });
    await store.dispatch(logout());
    expect(calls.find((c) => c.path === '/auth/logout')?.body).toEqual({ refreshToken: 'R2' });
    expect(store.getState().auth).toMatchObject({ token: null, refreshToken: null });
    expect(localStorage.getItem(sessionKey)).toBeNull();
  });

  it('logout still works when the server cannot be reached', async () => {
    const { api } = fakeApi({
      'POST /auth/login': () => ({ accessToken: 'A1', refreshToken: 'R1', expiresIn: 900, user: { id: 'u', name: 'Ali', role: 'owner' } }),
      'POST /auth/logout': () => new Error('offline'),
    });
    const store = makeStore({ api });
    store.dispatch(hydrate(null));
    await store.dispatch(login({ shop: 's', login: 'o', password: 'p' }));
    await store.dispatch(logout());
    expect(store.getState().auth.token).toBeNull();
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

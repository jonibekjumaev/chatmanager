import { describe, expect, it, vi } from 'vitest';
import { hydrate, tokensRefreshed } from '@/features/auth/authSlice';
import { conversationSelectors, fetchThread, inboxActions } from '@/features/inbox/inboxSlice';
import { startRealtime } from '@/features/inbox/realtime';
import { makeStore } from '@/store';
import { conv, fakeApi, msg } from './helpers';

function fakeSocket() {
  const handlers = new Map<string, (...a: any[]) => void>();
  const socket = {
    auth: {},
    on: (e: string, h: (...a: any[]) => void) => (handlers.set(e, h), socket),
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  return { socket, emit: (e: string, ...a: unknown[]) => handlers.get(e)?.(...a) };
}

const setup = () => {
  const routes = {
    'GET /conversations': () => ({ items: [conv({ id: 'c1' })], nextCursor: null }),
    'GET /conversations/c1/messages?limit=30': () => ({ items: [msg({ id: 'm1', seq: 1 })], hasMore: false }),
    'GET /conversations/c1/messages?limit=100&after=1': () => ({ items: [msg({ id: 'm2', seq: 2 })], hasMore: false }),
  };
  const f = fakeApi(routes);
  const store = makeStore({ api: f.api });
  store.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
  const s = fakeSocket();
  const stop = startRealtime('http://api', 'T', store.dispatch, store.getState, () => s.socket as never);
  return { store, stop, ...s, calls: f.calls };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('realtime', () => {
  it('goes online and loads the list on connect', async () => {
    const { store, emit } = setup();
    emit('connect');
    await tick();
    expect(store.getState().inbox.connection).toBe('online');
    expect(conversationSelectors.selectIds(store.getState())).toEqual(['c1']);
  });

  it('applies conversation and message events', async () => {
    const { store, emit } = setup();
    emit('connect');
    await store.dispatch(fetchThread('c1'));
    emit('message:new', { conversationId: 'c1', message: msg({ id: 'm9', seq: 9 }) });
    emit('conversation:updated', { conversation: conv({ id: 'c1', mode: 'human', unreadCount: 4 }) });
    expect(store.getState().inbox.threads.c1!.items.map((m) => m.id)).toEqual(['m1', 'm9']);
    expect(conversationSelectors.selectById(store.getState(), 'c1')).toMatchObject({ mode: 'human', unreadCount: 4 });
  });

  it('after a reconnect it fills only the gap in the open conversation', async () => {
    const { store, emit, calls } = setup();
    emit('connect');
    store.dispatch(inboxActions.select('c1'));
    await store.dispatch(fetchThread('c1'));
    emit('disconnect');
    expect(store.getState().inbox.connection).toBe('offline');
    emit('connect');
    await tick();
    await tick();
    expect(calls.some((c) => c.path === '/conversations/c1/messages?limit=100&after=1')).toBe(true);
    expect(store.getState().inbox.threads.c1!.items.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('an unauthorized socket with no way to renew ends the session instead of retrying forever', async () => {
    const { store, emit, socket } = setup();
    emit('connect_error', new Error('unauthorized'));
    expect(socket.disconnect).toHaveBeenCalled();
    await tick();
    expect(store.getState().auth.token).toBeNull();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('an expired token is renewed and the socket connects again (session kept)', async () => {
    const f = fakeApi({ 'GET /conversations': () => ({ items: [], nextCursor: null }) });
    const store = makeStore({ api: f.api });
    store.dispatch(hydrate({ token: 'T', refreshToken: 'R', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: 1 }));
    f.api.refresh = vi.fn(async () => {
      store.dispatch(tokensRefreshed({ token: 'T2', refreshToken: 'R2', expiresAt: Date.now() + 1e6 }));
      return true;
    });
    const s = fakeSocket();
    let getToken!: () => string;
    startRealtime('http://api', 'T', store.dispatch, store.getState, ((_u: string, _t: string, g: () => string) => {
      getToken = g;
      return s.socket;
    }) as never);
    s.emit('connect_error', new Error('unauthorized'));
    await tick();
    expect(f.api.refresh).toHaveBeenCalledTimes(1);
    expect(s.socket.connect).toHaveBeenCalled();
    expect(store.getState().auth.token).toBe('T2');
    expect(getToken()).toBe('T2'); // the reconnect handshake uses the new token
  });

  it('keeps the session and retries later when the renewal fails on the network', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeApi({});
      const store = makeStore({ api: f.api });
      store.dispatch(hydrate({ token: 'T', refreshToken: 'R', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: 1 }));
      f.api.refresh = vi.fn(async () => {
        throw new Error('offline');
      });
      const s = fakeSocket();
      startRealtime('http://api', 'T', store.dispatch, store.getState, () => s.socket as never);
      s.emit('connect_error', new Error('unauthorized'));
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getState().auth.token).toBe('T');
      expect(s.socket.connect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(s.socket.connect).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('other connection errors only mark offline (the socket retries by itself)', () => {
    const { store, emit, socket } = setup();
    emit('connect_error', new Error('xhr poll error'));
    expect(store.getState().inbox.connection).toBe('offline');
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(store.getState().auth.token).toBe('T');
  });

  it('typing indicator expires if the reply never comes', () => {
    vi.useFakeTimers();
    try {
      const { store, emit } = setup();
      emit('ai:typing', { conversationId: 'c1' });
      expect(store.getState().inbox.typing.c1).toBe(true);
      vi.advanceTimersByTime(46_000);
      expect(store.getState().inbox.typing.c1).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stopping closes the socket', () => {
    const { stop, socket } = setup();
    stop();
    expect(socket.disconnect).toHaveBeenCalled();
  });
});

import { describe, expect, it } from 'vitest';
import { loggedOut } from '@/features/auth/authSlice';
import {
  changeMode,
  conversationSelectors,
  fetchConversations,
  fetchOlder,
  fetchThread,
  fillGap,
  inboxActions,
  mergeMessages,
  sendMessage,
} from '@/features/inbox/inboxSlice';
import { makeStore } from '@/store';
import { conv, fakeApi, msg } from './helpers';

describe('mergeMessages', () => {
  it('sorts by seq and removes duplicates by id', () => {
    const r = mergeMessages([msg({ id: 'b', seq: 2 })], [msg({ id: 'a', seq: 1 }), msg({ id: 'b', seq: 2 }), msg({ id: 'c', seq: 3 })]);
    expect(r.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });
  it('a stale copy never downgrades a message status', () => {
    const sent = msg({ id: 'a', seq: 1, direction: 'out', status: 'sent' });
    const late = msg({ id: 'a', seq: 1, direction: 'out', status: 'pending' });
    expect(mergeMessages([sent], [late])[0]!.status).toBe('sent');
    expect(mergeMessages([late], [sent])[0]!.status).toBe('sent');
  });
});

describe('inbox store', () => {
  const setup = (routes: Parameters<typeof fakeApi>[0] = {}) => {
    const f = fakeApi(routes);
    return { store: makeStore({ api: f.api }), ...f };
  };

  it('keeps conversations newest first and moves one up when it gets a new message', async () => {
    const { store } = setup({
      'GET /conversations': () => ({
        items: [conv({ id: 'a', lastMessageAt: '2026-01-02T00:00:00Z' }), conv({ id: 'b', lastMessageAt: '2026-01-01T00:00:00Z' })],
        nextCursor: null,
      }),
    });
    await store.dispatch(fetchConversations());
    expect(conversationSelectors.selectIds(store.getState())).toEqual(['a', 'b']);
    store.dispatch(inboxActions.conversationUpdated(conv({ id: 'b', lastMessageAt: '2026-01-03T00:00:00Z', unreadCount: 1 })));
    expect(conversationSelectors.selectIds(store.getState())).toEqual(['b', 'a']);
    expect(conversationSelectors.selectById(store.getState(), 'b')?.unreadCount).toBe(1);
  });

  it('a refetch does not throw away an event that arrived while it was in flight', async () => {
    const { store } = setup({
      'GET /conversations': () => ({ items: [conv({ id: 'a', lastMessageAt: '2026-01-01T00:00:00Z', unreadCount: 0 })], nextCursor: 'x' }),
    });
    await store.dispatch(fetchConversations());
    store.dispatch(inboxActions.conversationUpdated(conv({ id: 'new', lastMessageAt: '2026-01-05T00:00:00Z' })));
    await store.dispatch(fetchConversations());
    expect(conversationSelectors.selectIds(store.getState())).toEqual(['new', 'a']);
  });

  it('loads a thread, then merges live messages into it without duplicates', async () => {
    const { store } = setup({
      'GET /conversations/c1/messages': () => ({ items: [msg({ id: 'm1', seq: 1 }), msg({ id: 'm2', seq: 2 })], hasMore: true }),
    });
    await store.dispatch(fetchThread('c1'));
    store.dispatch(inboxActions.messageReceived({ conversationId: 'c1', message: msg({ id: 'm3', seq: 3 }) }));
    store.dispatch(inboxActions.messageReceived({ conversationId: 'c1', message: msg({ id: 'm3', seq: 3 }) }));
    const t = store.getState().inbox.threads.c1!;
    expect(t.items.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(t.status).toBe('ready');
    expect(t.hasMore).toBe(true);
  });

  it('ignores live messages for a thread that was never opened (it is loaded whole when opened)', () => {
    const { store } = setup();
    store.dispatch(inboxActions.messageReceived({ conversationId: 'zzz', message: msg({ id: 'm', seq: 9, conversationId: 'zzz' }) }));
    expect(store.getState().inbox.threads.zzz).toBeUndefined();
  });

  it('fetchOlder asks for messages before the oldest one it has', async () => {
    const { store, calls } = setup({
      'GET /conversations/c1/messages?limit=30&before=': () => ({ items: [msg({ id: 'm0', seq: 1 })], hasMore: false }),
      'GET /conversations/c1/messages?limit=30': () => ({ items: [msg({ id: 'm1', seq: 5 })], hasMore: true }),
    });
    await store.dispatch(fetchThread('c1'));
    await store.dispatch(fetchOlder('c1'));
    expect(calls.at(-1)!.path).toBe('/conversations/c1/messages?limit=30&before=5');
    const t = store.getState().inbox.threads.c1!;
    expect(t.items.map((m) => m.seq)).toEqual([1, 5]);
    expect(t.hasMore).toBe(false);
  });

  it('fillGap pages through everything after the newest known message', async () => {
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => msg({ id: `m${from + i}`, seq: from + i }));
    const { store, calls } = setup({
      'GET /conversations/c1/messages?limit=30': () => ({ items: [msg({ id: 'm1', seq: 1 })], hasMore: false }),
      'GET /conversations/c1/messages?limit=100&after=1': () => ({ items: page(2, 100), hasMore: false }),
      'GET /conversations/c1/messages?limit=100&after=101': () => ({ items: page(102, 5), hasMore: false }),
    });
    await store.dispatch(fetchThread('c1'));
    await store.dispatch(fillGap('c1'));
    expect(calls.map((c) => c.path).slice(-2)).toEqual([
      '/conversations/c1/messages?limit=100&after=1',
      '/conversations/c1/messages?limit=100&after=101',
    ]);
    expect(store.getState().inbox.threads.c1!.items).toHaveLength(106);
  });

  it('a failed thread load keeps already loaded messages and reports the error', async () => {
    let fail = false;
    const { store } = setup({
      'GET /conversations/c1/messages': () => (fail ? new Error('Server xatosi') : { items: [msg({ id: 'm1', seq: 1 })], hasMore: false }),
    });
    await store.dispatch(fetchThread('c1'));
    fail = true;
    await store.dispatch(fetchThread('c1'));
    const t = store.getState().inbox.threads.c1!;
    expect(t.status).toBe('ready');
    expect(t.items).toHaveLength(1);
    expect(t.error).toBe('Server xatosi');
  });

  it('sending adds the saved message once, even if the socket event arrives too', async () => {
    const saved = msg({ id: 'o1', seq: 2, direction: 'out', sentBy: 'agent', status: 'pending', text: 'Salom' });
    const { store, calls } = setup({
      'GET /conversations/c1/messages': () => ({ items: [msg({ id: 'm1', seq: 1 })], hasMore: false }),
      'POST /conversations/c1/messages': () => saved,
    });
    await store.dispatch(fetchThread('c1'));
    store.dispatch(inboxActions.messageReceived({ conversationId: 'c1', message: saved })); // socket first
    await store.dispatch(sendMessage({ conversationId: 'c1', text: 'Salom' }));
    expect(store.getState().inbox.threads.c1!.items.map((m) => m.id)).toEqual(['m1', 'o1']);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { text: 'Salom' } });
  });

  it('a failed send keeps the error for the composer', async () => {
    const { store } = setup({ 'POST /conversations/c1/messages': () => new Error('Could not queue the message') });
    await store.dispatch(sendMessage({ conversationId: 'c1', text: 'x' }));
    expect(store.getState().inbox.sendError).toBe('Could not queue the message');
  });

  it('typing shows until the reply arrives or the chat leaves AI mode', async () => {
    const { store } = setup({
      'GET /conversations/c1/messages': () => ({ items: [], hasMore: false }),
      'PATCH /conversations/c1/mode': () => conv({ id: 'c1', mode: 'human' }),
    });
    await store.dispatch(fetchThread('c1'));
    store.dispatch(inboxActions.aiTyping('c1'));
    expect(store.getState().inbox.typing.c1).toBe(true);
    store.dispatch(inboxActions.messageReceived({ conversationId: 'c1', message: msg({ id: 'o', seq: 1, direction: 'out', sentBy: 'ai' }) }));
    expect(store.getState().inbox.typing.c1).toBeUndefined();
    store.dispatch(inboxActions.aiTyping('c1'));
    await store.dispatch(changeMode({ conversationId: 'c1', mode: 'human' }));
    expect(store.getState().inbox.typing.c1).toBeUndefined();
  });

  it('logging out wipes every conversation and message', async () => {
    const { store } = setup({ 'GET /conversations': () => ({ items: [conv({ id: 'a' })], nextCursor: null }) });
    await store.dispatch(fetchConversations());
    store.dispatch(loggedOut());
    expect(conversationSelectors.selectAll(store.getState())).toEqual([]);
    expect(store.getState().inbox.listStatus).toBe('idle');
  });
});

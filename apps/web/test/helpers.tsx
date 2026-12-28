import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Provider } from 'react-redux';
import type { ApiClient } from '@/lib/api';
import type { Conversation, Message } from '@/lib/types';
import { makeStore } from '@/store';

export const conv = (o: Partial<Conversation> & { id: string }): Conversation => ({
  channel: 'telegram',
  mode: 'ai',
  lastMessageAt: '2026-01-01T10:00:00.000Z',
  lastMessageText: 'salom',
  unreadCount: 0,
  contact: { id: 'c-' + o.id, name: 'Ali', phone: null },
  ...o,
});

export const msg = (o: Partial<Message> & { id: string; seq: number }): Message => ({
  conversationId: 'c1',
  direction: 'in',
  sentBy: 'customer',
  text: 'xabar ' + o.seq,
  transcript: null,
  attachments: null,
  status: 'received',
  createdAt: '2026-01-01T10:00:00.000Z',
  ...o,
});

/** A fake API: routes are matched by "METHOD path-prefix"; unknown calls fail the test loudly. */
export function fakeApi(routes: Record<string, (path: string, body?: unknown) => unknown>) {
  const calls: { method: string; path: string; body?: unknown; headers?: Record<string, string> }[] = [];
  const handle = (method: string) => async (path: string, body?: unknown, headers?: Record<string, string>) => {
    calls.push({ method, path, body, headers });
    // longest matching prefix wins, so '.../after=101' is not swallowed by '.../after=1'
    const key = Object.keys(routes)
      .filter((k) => k.startsWith(method + ' ') && path.startsWith(k.slice(method.length + 1)))
      .sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`unexpected ${method} ${path}`);
    const r = routes[key]!(path, body);
    if (r instanceof Error) throw r;
    return r;
  };
  const api = { get: handle('GET'), post: handle('POST'), patch: handle('PATCH'), put: handle('PUT'), delete: handle('DELETE'), upload: handle('POST') } as unknown as ApiClient;
  return { api, calls };
}

export function renderWithStore(ui: ReactElement, api: ApiClient, prepare?: (s: ReturnType<typeof makeStore>) => void) {
  const store = makeStore({ api });
  prepare?.(store);
  return { store, ...render(<Provider store={store}>{ui}</Provider>) };
}

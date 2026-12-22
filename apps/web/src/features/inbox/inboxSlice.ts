import { createAsyncThunk, createEntityAdapter, createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { Conversation, Message, Mode } from '@/lib/types';
import { loggedOut } from '@/features/auth/authSlice';
import type { ThunkExtra } from '@/store/types';

/** Newest conversation first; ties broken by id so the order is stable. */
export const byRecency = (a: Conversation, b: Conversation) => {
  const x = a.lastMessageAt ?? '';
  const y = b.lastMessageAt ?? '';
  if (x !== y) return x < y ? 1 : -1;
  return a.id < b.id ? 1 : -1;
};
export const conversationsAdapter = createEntityAdapter<Conversation>({ sortComparer: byRecency });

export interface Thread {
  /** Sorted by seq, no duplicates. */
  items: Message[];
  /** Older messages exist on the server. */
  hasMore: boolean;
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadingOlder: boolean;
  error: string | null;
}
const emptyThread = (): Thread => ({ items: [], hasMore: false, status: 'idle', loadingOlder: false, error: null });

export type Connection = 'connecting' | 'online' | 'offline';

interface InboxState {
  conversations: ReturnType<typeof conversationsAdapter.getInitialState>;
  listStatus: 'idle' | 'loading' | 'ready' | 'error';
  listError: string | null;
  nextCursor: string | null;
  loadingMore: boolean;
  selectedId: string | null;
  threads: Record<string, Thread>;
  /** Conversations where the AI is composing a reply right now. */
  typing: Record<string, true>;
  connection: Connection;
  sendError: string | null;
}

const initialState: InboxState = {
  conversations: conversationsAdapter.getInitialState(),
  listStatus: 'idle',
  listError: null,
  nextCursor: null,
  loadingMore: false,
  selectedId: null,
  threads: {},
  typing: {},
  connection: 'connecting',
  sendError: null,
};

/** Insert or replace by id, keep seq order. Pure, so it is easy to test. */
export function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) {
    const old = byId.get(m.id);
    // Never let a stale copy overwrite a newer status (e.g. a late "pending" after "sent").
    byId.set(m.id, old && rank(old.status) > rank(m.status) ? { ...m, status: old.status } : m);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}
const rank = (s: string) => ({ received: 0, pending: 1, sent: 2, failed: 2 })[s] ?? 0;

/** Thunk errors arrive serialised as plain `{message}` objects, not Error instances. */
const msg = (e: unknown) => (e as { message?: string } | null)?.message || 'Xatolik';
type Cfg = { extra: ThunkExtra; state: { inbox: InboxState } };

export const fetchConversations = createAsyncThunk<{ items: Conversation[]; nextCursor: string | null }, void, Cfg>(
  'inbox/fetchConversations',
  (_, { extra }) => extra.api.get('/conversations?limit=30'),
);

export const fetchMoreConversations = createAsyncThunk<{ items: Conversation[]; nextCursor: string | null }, void, Cfg>(
  'inbox/fetchMoreConversations',
  (_, { extra, getState }) => {
    const cursor = getState().inbox.nextCursor;
    if (!cursor) throw new Error('no more');
    return extra.api.get(`/conversations?limit=30&cursor=${encodeURIComponent(cursor)}`);
  },
);

export const fetchThread = createAsyncThunk<{ items: Message[]; hasMore: boolean }, string, Cfg>(
  'inbox/fetchThread',
  (id, { extra }) => extra.api.get(`/conversations/${id}/messages?limit=30`),
);

export const fetchOlder = createAsyncThunk<{ items: Message[]; hasMore: boolean }, string, Cfg>(
  'inbox/fetchOlder',
  (id, { extra, getState }) => {
    const first = getState().inbox.threads[id]?.items[0];
    if (!first) throw new Error('nothing loaded');
    return extra.api.get(`/conversations/${id}/messages?limit=30&before=${first.seq}`);
  },
);

/** After a reconnect: fetch everything we missed in this conversation, in pages. */
export const fillGap = createAsyncThunk<Message[], string, Cfg>('inbox/fillGap', async (id, { extra, getState }) => {
  const out: Message[] = [];
  let after = getState().inbox.threads[id]?.items.at(-1)?.seq ?? 0;
  for (let i = 0; i < 20; i++) {
    const page = await extra.api.get<{ items: Message[]; hasMore: boolean }>(
      `/conversations/${id}/messages?limit=100&after=${after}`,
    );
    out.push(...page.items);
    const last = page.items.at(-1);
    if (!last || page.items.length < 100) break;
    after = last.seq;
  }
  return out;
});

/** `key` makes a retry safe: the server sends the same text only once for the same key. */
export const sendMessage = createAsyncThunk<Message, { conversationId: string; text: string; key?: string }, Cfg>(
  'inbox/sendMessage',
  ({ conversationId, text, key }, { extra }) =>
    extra.api.post(`/conversations/${conversationId}/messages`, { text }, key ? { 'Idempotency-Key': key } : undefined),
);

export const changeMode = createAsyncThunk<Conversation, { conversationId: string; mode: Mode }, Cfg>(
  'inbox/changeMode',
  ({ conversationId, mode }, { extra }) => extra.api.patch(`/conversations/${conversationId}/mode`, { mode }),
);

export const markRead = createAsyncThunk<Conversation, string, Cfg>('inbox/markRead', (id, { extra }) =>
  extra.api.post(`/conversations/${id}/read`),
);

const slice = createSlice({
  name: 'inbox',
  initialState,
  reducers: {
    select(state, a: PayloadAction<string | null>) {
      state.selectedId = a.payload;
      state.sendError = null;
    },
    setConnection(state, a: PayloadAction<Connection>) {
      state.connection = a.payload;
    },
    // ---- realtime events (apps/api/src/events/events.service.ts) ----
    conversationUpdated(state, a: PayloadAction<Conversation>) {
      conversationsAdapter.upsertOne(state.conversations, a.payload);
      // A handoff or a human taking over means the AI is no longer writing.
      if (a.payload.mode !== 'ai') delete state.typing[a.payload.id];
    },
    messageReceived(state, a: PayloadAction<{ conversationId: string; message: Message }>) {
      const { conversationId, message } = a.payload;
      const t = state.threads[conversationId];
      // A thread nobody opened is loaded from the server when it is opened; do not build a partial one.
      if (t && t.status === 'ready') t.items = mergeMessages(t.items, [message]);
      if (message.direction === 'out') delete state.typing[conversationId];
    },
    aiTyping(state, a: PayloadAction<string>) {
      state.typing[a.payload] = true;
    },
    typingExpired(state, a: PayloadAction<string>) {
      delete state.typing[a.payload];
    },
    clearSendError(state) {
      state.sendError = null;
    },
  },
  extraReducers: (b) => {
    // Another person may log in on this browser next: nothing of the old shop may remain.
    b.addCase(loggedOut, () => initialState);
    b.addCase(fetchConversations.pending, (s) => {
      if (s.listStatus !== 'ready') s.listStatus = 'loading';
      s.listError = null;
    });
    b.addCase(fetchConversations.fulfilled, (s, a) => {
      // Upsert instead of replace: events that arrived meanwhile must not be lost.
      conversationsAdapter.upsertMany(s.conversations, a.payload.items);
      if (s.listStatus !== 'ready') s.nextCursor = a.payload.nextCursor;
      s.listStatus = 'ready';
    });
    b.addCase(fetchConversations.rejected, (s, a) => {
      if (s.listStatus !== 'ready') s.listStatus = 'error';
      s.listError = msg(a.error);
    });
    b.addCase(fetchMoreConversations.pending, (s) => {
      s.loadingMore = true;
    });
    b.addCase(fetchMoreConversations.fulfilled, (s, a) => {
      s.loadingMore = false;
      conversationsAdapter.upsertMany(s.conversations, a.payload.items);
      s.nextCursor = a.payload.nextCursor;
    });
    b.addCase(fetchMoreConversations.rejected, (s, a) => {
      s.loadingMore = false;
      s.listError = msg(a.error);
    });

    b.addCase(fetchThread.pending, (s, a) => {
      const t = (s.threads[a.meta.arg] ??= emptyThread());
      if (t.status !== 'ready') t.status = 'loading';
      t.error = null;
    });
    b.addCase(fetchThread.fulfilled, (s, a) => {
      const t = (s.threads[a.meta.arg] ??= emptyThread());
      t.items = mergeMessages(t.items, a.payload.items);
      if (t.status !== 'ready') t.hasMore = a.payload.hasMore;
      t.status = 'ready';
    });
    b.addCase(fetchThread.rejected, (s, a) => {
      const t = (s.threads[a.meta.arg] ??= emptyThread());
      if (t.status !== 'ready') t.status = 'error';
      t.error = msg(a.error);
    });
    b.addCase(fetchOlder.pending, (s, a) => {
      const t = s.threads[a.meta.arg];
      if (t) t.loadingOlder = true;
    });
    b.addCase(fetchOlder.fulfilled, (s, a) => {
      const t = s.threads[a.meta.arg];
      if (!t) return;
      t.loadingOlder = false;
      t.items = mergeMessages(t.items, a.payload.items);
      t.hasMore = a.payload.hasMore;
    });
    b.addCase(fetchOlder.rejected, (s, a) => {
      const t = s.threads[a.meta.arg];
      if (t) {
        t.loadingOlder = false;
        t.error = msg(a.error);
      }
    });
    b.addCase(fillGap.fulfilled, (s, a) => {
      const t = s.threads[a.meta.arg];
      if (t) t.items = mergeMessages(t.items, a.payload);
    });

    b.addCase(sendMessage.pending, (s) => {
      s.sendError = null;
    });
    b.addCase(sendMessage.fulfilled, (s, a) => {
      const t = s.threads[a.payload.conversationId];
      if (t) t.items = mergeMessages(t.items, [a.payload]);
    });
    b.addCase(sendMessage.rejected, (s, a) => {
      s.sendError = msg(a.error);
    });
    b.addCase(changeMode.fulfilled, (s, a) => {
      conversationsAdapter.upsertOne(s.conversations, a.payload);
      if (a.payload.mode !== 'ai') delete s.typing[a.payload.id];
    });
    b.addCase(markRead.fulfilled, (s, a) => {
      conversationsAdapter.upsertOne(s.conversations, a.payload);
    });
  },
});

export const inboxActions = slice.actions;
export const inboxReducer = slice.reducer;
export const conversationSelectors = conversationsAdapter.getSelectors((s: { inbox: InboxState }) => s.inbox.conversations);
export type { InboxState };

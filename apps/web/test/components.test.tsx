import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';
import { hydrate } from '@/features/auth/authSlice';
import { ChatPanel } from '@/features/inbox/ChatPanel';
import { ConversationList } from '@/features/inbox/ConversationList';
import { fetchConversations, inboxActions } from '@/features/inbox/inboxSlice';
import { conv, fakeApi, msg, renderWithStore } from './helpers';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/inbox' }));
beforeEach(() => replace.mockClear());

const session = { token: 'T', user: { id: 'u', name: 'Ali', role: 'owner' as const }, expiresAt: Date.now() + 1e6 };

describe('login page', () => {
  it('logs in and goes to the inbox', async () => {
    const { api, calls } = fakeApi({
      'POST /auth/login': () => ({ accessToken: 'JWT', expiresIn: 3600, user: session.user }),
    });
    renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Do‘kon'), '  termiz-tort ');
    await userEvent.type(screen.getByLabelText('Login'), 'owner');
    await userEvent.type(screen.getByLabelText('Parol'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/inbox'));
    expect(calls[0]!.body).toEqual({ shop: 'termiz-tort', login: 'owner', password: 'secret-pass' });
  });

  it('shows the server error and lets the user try again', async () => {
    const { api } = fakeApi({ 'POST /auth/login': () => new Error('Invalid credentials') });
    renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Do‘kon'), 's');
    await userEvent.type(screen.getByLabelText('Login'), 'o');
    await userEvent.type(screen.getByLabelText('Parol'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(screen.getByRole('button', { name: 'Kirish' })).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('an already logged in user is sent straight to the inbox', async () => {
    renderWithStore(<LoginPage />, fakeApi({}).api, (s) => s.dispatch(hydrate(session)));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/inbox'));
  });
});

describe('conversation list', () => {
  const listApi = (items = [conv({ id: 'a', unreadCount: 3, contact: { id: 'x', name: 'Ali', phone: null }, lastMessageText: 'Narxi qancha?' })], nextCursor: string | null = null) =>
    fakeApi({ 'GET /conversations': () => ({ items, nextCursor }) });

  it('shows name, last message, unread badge and mode, and selects on click', async () => {
    const { api } = listApi();
    const { store } = renderWithStore(<ConversationList />, api);
    await store.dispatch(fetchConversations());
    const row = await screen.findByRole('button', { name: /Ali/ });
    expect(row).toHaveTextContent('Narxi qancha?');
    expect(within(row).getByLabelText('3 ta o‘qilmagan')).toBeInTheDocument();
    expect(row).toHaveTextContent('AI');
    await userEvent.click(row);
    expect(store.getState().inbox.selectedId).toBe('a');
  });

  it('explains an empty inbox', async () => {
    const { store } = renderWithStore(<ConversationList />, listApi([]).api);
    await store.dispatch(fetchConversations());
    expect(await screen.findByText(/Hozircha suhbat yo‘q/)).toBeInTheDocument();
  });

  it('shows an error with a retry button when loading fails', async () => {
    let fail = true;
    const { api } = fakeApi({ 'GET /conversations': () => (fail ? new Error('Server xatosi') : { items: [conv({ id: 'a' })], nextCursor: null }) });
    const { store } = renderWithStore(<ConversationList />, api);
    await store.dispatch(fetchConversations());
    expect(await screen.findByRole('alert')).toHaveTextContent('Server xatosi');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Qayta urinish' }));
    expect(await screen.findByRole('button', { name: /Ali/ })).toBeInTheDocument();
  });

  it('"load more" appears only when there is a next page', async () => {
    const { store } = renderWithStore(<ConversationList />, listApi(undefined, 'cur').api);
    await store.dispatch(fetchConversations());
    expect(await screen.findByRole('button', { name: 'Yana ko‘rsatish' })).toBeInTheDocument();
  });
});

describe('chat panel', () => {
  const open = async (over: { mode?: 'ai' | 'human' | 'paused'; routes?: Parameters<typeof fakeApi>[0] } = {}) => {
    const f = fakeApi({
      'GET /conversations/c1/messages': () => ({
        items: [
          msg({ id: 'm1', seq: 1, text: 'Salom, <b>tort</b> bormi?' }),
          msg({ id: 'm2', seq: 2, direction: 'out', sentBy: 'ai', text: 'Ha, bor', status: 'sent' }),
        ],
        hasMore: false,
      }),
      ...over.routes,
    });
    const r = renderWithStore(<ChatPanel />, f.api, (s) => {
      s.dispatch(hydrate(session));
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1', mode: over.mode ?? 'ai', contact: { id: 'x', name: 'Ali', phone: '+998901234567' } })));
      s.dispatch(inboxActions.select('c1'));
    });
    await screen.findByText('Ha, bor');
    return { ...r, ...f };
  };

  it('shows a placeholder when nothing is selected', () => {
    renderWithStore(<ChatPanel />, fakeApi({}).api);
    expect(screen.getByText('Suhbatni tanlang')).toBeInTheDocument();
  });

  it('renders the history, escaping customer HTML, with who wrote each message', async () => {
    await open();
    expect(screen.getByText('Salom, <b>tort</b> bormi?')).toBeInTheDocument(); // as text, not markup
    expect(document.querySelector('.bubble b')).toBeNull();
    expect(document.querySelector('.bubble.out .who')).toHaveTextContent('AI');
    expect(screen.getByText(/\+998901234567/)).toBeInTheDocument();
  });

  it('labels the shop team\'s own messages "Siz" (the API calls them sentBy=agent)', async () => {
    const f = fakeApi({
      'GET /conversations/c1/messages': () => ({
        items: [msg({ id: 'o1', seq: 1, direction: 'out', sentBy: 'agent', status: 'sent', text: 'Operator javobi' })],
        hasMore: false,
      }),
    });
    renderWithStore(<ChatPanel />, f.api, (s) => {
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1' })));
      s.dispatch(inboxActions.select('c1'));
    });
    expect(await screen.findByText('Operator javobi')).toBeInTheDocument();
    expect(document.querySelector('.bubble.out .who')).toHaveTextContent('Siz');
  });

  it('switches mode through the API and reflects the answer', async () => {
    const { calls, store } = await open({
      routes: { 'PATCH /conversations/c1/mode': () => conv({ id: 'c1', mode: 'human' }) },
    });
    expect(screen.getByRole('button', { name: 'AI' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Operator' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Operator' })).toHaveAttribute('aria-pressed', 'true'));
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/conversations/c1/mode', body: { mode: 'human' } });
    expect(store.getState().inbox.conversations.entities.c1?.mode).toBe('human');
  });

  it('sends with Enter, trims, clears the box, and shows the saved message', async () => {
    const saved = msg({ id: 'o1', seq: 3, direction: 'out', sentBy: 'agent', status: 'pending', text: 'Rahmat' });
    const { calls } = await open({ routes: { 'POST /conversations/c1/messages': () => saved } });
    const box = screen.getByLabelText('Xabar');
    await userEvent.type(box, '  Rahmat  {Enter}');
    expect(await screen.findByText(/yuborilmoqda/)).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: 'Rahmat' });
  });

  it('retrying after a lost answer re-uses the same Idempotency-Key; new text gets a new one', async () => {
    let n = 0;
    const saved = msg({ id: 'o1', seq: 3, direction: 'out', sentBy: 'agent', status: 'pending', text: 'Rahmat' });
    const { calls } = await open({
      routes: { 'POST /conversations/c1/messages': () => (++n === 1 ? new Error("Serverga ulanib bo'lmadi") : saved) },
    });
    const box = screen.getByLabelText('Xabar');
    await userEvent.type(box, 'Rahmat{Enter}');
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Yuborish' }));
    await waitFor(() => expect(box).toHaveValue(''));
    const keys = calls.filter((c) => c.method === 'POST').map((c) => c.headers?.['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    await userEvent.type(box, 'Yana{Enter}');
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(3));
    expect(calls.filter((c) => c.method === 'POST')[2]!.headers?.['Idempotency-Key']).not.toBe(keys[0]);
  });

  it('shows why a message was not sent (e.g. the Instagram window)', async () => {
    await open({
      routes: {
        'GET /conversations/c1/messages': () => ({
          items: [msg({ id: 'm1', seq: 1 }), msg({ id: 'o1', seq: 2, direction: 'out', sentBy: 'ai', status: 'failed', text: 'Javob', failReason: 'Instagram 24 soatlik oynasi yopilgan' })],
          hasMore: false,
        }),
      },
    }).catch(() => undefined);
    expect(await screen.findByText('Instagram 24 soatlik oynasi yopilgan')).toBeInTheDocument();
    expect(screen.getByText(/yuborilmadi/)).toBeInTheDocument();
  });

  it('Shift+Enter adds a line instead of sending, and empty text cannot be sent', async () => {
    const { calls } = await open();
    const box = screen.getByLabelText('Xabar');
    expect(screen.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
    await userEvent.type(box, 'a{Shift>}{Enter}{/Shift}b');
    expect(box).toHaveValue('a\nb');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('keeps the typed text and shows the error when sending fails', async () => {
    await open({ routes: { 'POST /conversations/c1/messages': () => new Error('Could not queue the message') } });
    const box = screen.getByLabelText('Xabar');
    await userEvent.type(box, 'Muhim xabar{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not queue the message');
    expect(box).toHaveValue('Muhim xabar');
  });

  it('marks the chat read when it is opened with unread messages', async () => {
    const f = fakeApi({
      'GET /conversations/c1/messages': () => ({ items: [msg({ id: 'm1', seq: 1 })], hasMore: false }),
      'POST /conversations/c1/read': () => conv({ id: 'c1', unreadCount: 0 }),
    });
    const { store } = renderWithStore(<ChatPanel />, f.api, (s) => {
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1', unreadCount: 2 })));
      s.dispatch(inboxActions.select('c1'));
    });
    await waitFor(() => expect(f.calls.some((c) => c.path === '/conversations/c1/read')).toBe(true));
    await waitFor(() => expect(store.getState().inbox.conversations.entities.c1?.unreadCount).toBe(0));
  });

  it('shows failed messages and the AI typing indicator; disables sending while offline', async () => {
    const f = fakeApi({
      'GET /conversations/c1/messages': () => ({
        items: [msg({ id: 'o1', seq: 1, direction: 'out', sentBy: 'agent', status: 'failed', text: 'x' })],
        hasMore: false,
      }),
    });
    const { store } = renderWithStore(<ChatPanel />, f.api, (s) => {
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1' })));
      s.dispatch(inboxActions.select('c1'));
    });
    expect(await screen.findByText(/yuborilmadi/)).toBeInTheDocument();
    store.dispatch(inboxActions.aiTyping('c1'));
    expect(await screen.findByText('AI yozmoqda…')).toBeInTheDocument();
    store.dispatch(inboxActions.setConnection('offline'));
    await waitFor(() => expect(screen.getByLabelText('Xabar')).toBeDisabled());
  });

  it('loads older messages on demand', async () => {
    const f = fakeApi({
      'GET /conversations/c1/messages?limit=30&before=': () => ({ items: [msg({ id: 'm0', seq: 1, text: 'eski xabar' })], hasMore: false }),
      'GET /conversations/c1/messages?limit=30': () => ({ items: [msg({ id: 'm5', seq: 5, text: 'yangi xabar' })], hasMore: true }),
    });
    renderWithStore(<ChatPanel />, f.api, (s) => {
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1' })));
      s.dispatch(inboxActions.select('c1'));
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Oldingi xabarlar' }));
    expect(await screen.findByText('eski xabar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Oldingi xabarlar' })).toBeNull();
  });
});

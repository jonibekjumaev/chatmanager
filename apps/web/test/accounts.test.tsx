import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate, login } from '@/features/auth/authSlice';
import { normalizePhone } from '@/features/auth/phone';
import { TeamPage } from '@/features/team/TeamPage';
import LoginPage from '@/app/login/page';
import SignupPage from '@/app/signup/page';
import ForgotPage from '@/app/forgot/page';
import InvitePage from '@/app/invite/[token]/page';
import { makeStore } from '@/store';
import { fakeApi, renderWithStore } from './helpers';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/',
  useParams: () => ({ token: 'invite-token-123456789012' }),
}));

const session = { accessToken: 'A', refreshToken: 'R', expiresIn: 900, user: { id: 'u1', name: 'Ali', role: 'owner' } };
const as = (role: 'owner' | 'operator', id = 'u1') => (s: ReturnType<typeof makeStore>) =>
  s.dispatch(hydrate({ token: 'T', user: { id, name: 'A', role }, expiresAt: Date.now() + 1e6 }));
const tgSession = { sessionId: 'S'.repeat(24), url: 'https://t.me/testbot?start=v_abc', expiresInSeconds: 900 };

describe('normalizePhone', () => {
  it.each([
    ['90 123 45 67', '+998901234567'],
    ['+998 (90) 123-45-67', '+998901234567'],
    ['998901234567', '+998901234567'],
  ])('%s', (i, o) => expect(normalizePhone(i)).toBe(o));
  it.each(['', '123', '+79001234567', 'abc'])('rejects %s', (i) => expect(normalizePhone(i)).toBeNull());
});

describe('login page', () => {
  it('signs in with a normalized phone number', async () => {
    const { api, calls } = fakeApi({ 'POST /auth/login': () => session });
    const { store } = renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '90 123 45 67');
    await userEvent.type(screen.getByLabelText('Parol'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    await waitFor(() => expect(store.getState().auth.token).toBe('A'));
    expect(calls[0]!.body).toEqual({ phone: '+998901234567', password: 'secret-pass' });
  });

  it('a wrong password shows one plain message', async () => {
    const { api } = fakeApi({ 'POST /auth/login': () => new Error('Invalid credentials') });
    renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.type(screen.getByLabelText('Parol'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Telefon yoki parol noto‘g‘ri');
  });

  it('refuses a bad phone number without calling the server', async () => {
    const { api, calls } = fakeApi({});
    renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '123');
    await userEvent.type(screen.getByLabelText('Parol'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Telefon raqami to‘g‘ri emas');
    expect(calls).toHaveLength(0);
  });

  it('someone in two shops chooses one; nothing is saved before that', async () => {
    const { api, calls } = fakeApi({
      'POST /auth/login': () => ({
        status: 'choose_shop',
        selectionToken: 'SEL',
        shops: [
          { membershipId: 'm1', name: 'Shop A', role: 'operator' },
          { membershipId: 'm2', name: 'Shop B', role: 'owner' },
        ],
      }),
      'POST /auth/select-shop': () => ({ ...session, user: { id: 'u2', name: 'Vali', role: 'owner' } }),
    });
    const { store } = renderWithStore(<LoginPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.type(screen.getByLabelText('Parol'), 'pw');
    await userEvent.click(screen.getByRole('button', { name: 'Kirish' }));
    await screen.findByRole('heading', { name: 'Qaysi do‘kon?' });
    expect(store.getState().auth.token).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Shop B/ }));
    await waitFor(() => expect(store.getState().auth.token).toBe('A'));
    expect(calls.at(-1)).toMatchObject({ path: '/auth/select-shop', body: { selectionToken: 'SEL', membershipId: 'm2' } });
  });
});

describe('auth thunks', () => {
  it('login with the old shop + login form still works', async () => {
    const { api } = fakeApi({ 'POST /auth/login': () => session });
    const store = makeStore({ api });
    await store.dispatch(login({ shop: 's', login: 'o', password: 'p' }));
    expect(store.getState().auth.token).toBe('A');
  });
});

describe('sign-up page', () => {
  it('phone -> Telegram link -> code and shop details -> logged in', async () => {
    const { api, calls } = fakeApi({
      'POST /auth/signup/start': () => tgSession,
      'POST /auth/signup': () => ({ ...session, shop: { id: 't', name: 'Termiz Tort' } }),
    });
    const { store } = renderWithStore(<SignupPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '90 123 45 67');
    await userEvent.click(screen.getByRole('button', { name: 'Davom etish' }));
    const link = await screen.findByRole('link', { name: 'Telegram’da ochish' });
    expect(link).toHaveAttribute('href', tgSession.url);
    expect(calls[0]).toMatchObject({ path: '/auth/signup/start', body: { phone: '+998901234567' } });

    await userEvent.type(screen.getByLabelText('Telegram’dagi kod'), '123456');
    await userEvent.type(screen.getByLabelText('Do‘kon nomi'), 'Termiz Tort');
    await userEvent.type(screen.getByLabelText('Ismingiz'), 'Ali Valiyev');
    await userEvent.type(screen.getByLabelText(/^Parol/), 'long enough pw');
    await userEvent.click(screen.getByRole('button', { name: 'Do‘konni yaratish' }));
    await waitFor(() => expect(store.getState().auth.token).toBe('A'));
    expect(calls[1]).toMatchObject({
      path: '/auth/signup',
      body: { sessionId: tgSession.sessionId, code: '123456', shopName: 'Termiz Tort', name: 'Ali Valiyev', password: 'long enough pw' },
    });
  });

  it('shows the server\'s message (wrong code) and keeps the form', async () => {
    const { api } = fakeApi({
      'POST /auth/signup/start': () => tgSession,
      'POST /auth/signup': () => new Error('Kod noto‘g‘ri yoki eskirgan'),
    });
    renderWithStore(<SignupPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.click(screen.getByRole('button', { name: 'Davom etish' }));
    await userEvent.type(await screen.findByLabelText('Telegram’dagi kod'), '000000');
    await userEvent.type(screen.getByLabelText('Do‘kon nomi'), 'Shop');
    await userEvent.type(screen.getByLabelText('Ismingiz'), 'Ali');
    await userEvent.type(screen.getByLabelText(/^Parol/), 'long enough pw');
    await userEvent.click(screen.getByRole('button', { name: 'Do‘konni yaratish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Kod noto‘g‘ri yoki eskirgan');
    expect(screen.getByLabelText('Do‘kon nomi')).toHaveValue('Shop');
  });
});

describe('forgot password page', () => {
  it('sets a new password with the Telegram code', async () => {
    const { api, calls } = fakeApi({ 'POST /auth/password-reset/start': () => tgSession, 'POST /auth/password-reset': () => null });
    renderWithStore(<ForgotPage />, api, (s) => s.dispatch(hydrate(null)));
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.click(screen.getByRole('button', { name: 'Davom etish' }));
    await userEvent.type(await screen.findByLabelText('Telegram’dagi kod'), '654321');
    await userEvent.type(screen.getByLabelText(/Yangi parol/), 'brand new password');
    await userEvent.click(screen.getByRole('button', { name: 'Parolni almashtirish' }));
    expect(await screen.findByText(/Parol yangilandi/)).toBeInTheDocument();
    expect(calls[1]!.body).toEqual({ sessionId: tgSession.sessionId, code: '654321', password: 'brand new password' });
  });
});

describe('invite page', () => {
  const preview = { shopName: 'Termiz Tort', role: 'operator', expiresAt: '2026-12-31T00:00:00Z' };

  it('shows the shop and role, then joins', async () => {
    const { api, calls } = fakeApi({
      'GET /auth/invite/': () => preview,
      'POST /auth/invite/start': () => tgSession,
      'POST /auth/invite/accept': () => ({ ...session, user: { id: 'u9', name: 'Sardor', role: 'operator' } }),
    });
    const { store } = renderWithStore(<InvitePage />, api, (s) => s.dispatch(hydrate(null)));
    expect(await screen.findByText('Termiz Tort')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.click(screen.getByRole('button', { name: 'Davom etish' }));
    await userEvent.type(await screen.findByLabelText('Telegram’dagi kod'), '111222');
    await userEvent.type(screen.getByLabelText('Ismingiz'), 'Sardor');
    await userEvent.type(screen.getByLabelText(/^Parol/), 'long enough pw');
    await userEvent.click(screen.getByRole('button', { name: 'Jamoaga qo‘shilish' }));
    await waitFor(() => expect(store.getState().auth.user?.role).toBe('operator'));
    expect(calls.find((c) => c.path === '/auth/invite/start')!.body).toEqual({ token: 'invite-token-123456789012', phone: '+998901234567' });
    expect(calls.find((c) => c.path === '/auth/invite/accept')!.body).toMatchObject({ token: 'invite-token-123456789012', code: '111222', name: 'Sardor' });
  });

  it('a person with an account can leave name and password empty', async () => {
    const { api, calls } = fakeApi({
      'GET /auth/invite/': () => preview,
      'POST /auth/invite/start': () => tgSession,
      'POST /auth/invite/accept': () => session,
    });
    renderWithStore(<InvitePage />, api, (s) => s.dispatch(hydrate(null)));
    await screen.findByText('Termiz Tort');
    await userEvent.type(screen.getByLabelText('Telefon raqam'), '901234567');
    await userEvent.click(screen.getByRole('button', { name: 'Davom etish' }));
    await userEvent.type(await screen.findByLabelText('Telegram’dagi kod'), '111222');
    await userEvent.click(screen.getByRole('button', { name: 'Jamoaga qo‘shilish' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/auth/invite/accept')).toBe(true));
    expect(Object.keys(calls.find((c) => c.path === '/auth/invite/accept')!.body as object).sort()).toEqual(['code', 'sessionId', 'token']);
  });

  it('a used or expired link says so and offers no form', async () => {
    const { api } = fakeApi({ 'GET /auth/invite/': () => new Error('Taklif eskirgan, ishlatilgan yoki bekor qilingan.') });
    renderWithStore(<InvitePage />, api, (s) => s.dispatch(hydrate(null)));
    expect(await screen.findByRole('alert')).toHaveTextContent('Taklif eskirgan');
    expect(screen.queryByLabelText('Telefon raqam')).toBeNull();
  });
});

describe('team page', () => {
  const m = (o = {}) => ({ id: 'm1', userId: 'u1', name: 'Ali', phone: '+998901000001', role: 'owner', status: 'active', createdAt: '2026-01-01T00:00:00Z', ...o });

  it('lists people; the only owner cannot be removed; an operator can, after a confirmation', async () => {
    let members = [m(), m({ id: 'm2', userId: 'u2', name: 'Vali', role: 'operator' })];
    const { api, calls } = fakeApi({
      'GET /team/members': () => members,
      'GET /team/invitations': () => [],
      'DELETE /team/members/m2': () => {
        members = members.filter((x) => x.id !== 'm2');
        return null;
      },
    });
    renderWithStore(<TeamPage />, api, as('owner'));
    const ali = (await screen.findByText('Ali')).closest('article')!;
    expect(within(ali).getByText('Oxirgi ega o‘chirilmaydi')).toBeInTheDocument();
    expect(within(ali).getByText('(siz)')).toBeInTheDocument();
    const vali = screen.getByText('Vali').closest('article')!;
    await userEvent.click(within(vali).getByRole('button', { name: 'Jamoadan o‘chirish' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false); // not yet: asks first
    await userEvent.click(within(vali).getByRole('button', { name: 'Ha, o‘chirish' }));
    await waitFor(() => expect(screen.queryByText('Vali')).toBeNull());
  });

  it('removed people are not listed', async () => {
    const { api } = fakeApi({
      'GET /team/members': () => [m(), m({ id: 'm3', userId: 'u3', name: 'Gone', status: 'removed' })],
      'GET /team/invitations': () => [],
    });
    renderWithStore(<TeamPage />, api, as('owner'));
    await screen.findByText('Ali');
    expect(screen.queryByText('Gone')).toBeNull();
  });

  it('creates an invitation, shows the link once, and lists it as pending', async () => {
    let pending: object[] = [];
    const { api, calls } = fakeApi({
      'GET /team/members': () => [m()],
      'GET /team/invitations': () => pending,
      'POST /team/invitations': () => {
        pending = [{ id: 'i1', role: 'operator', expiresAt: '2030-01-03T10:00:00Z', createdAt: '2030-01-01T10:00:00Z' }];
        return { id: 'i1', role: 'operator', token: 'TOK', url: 'https://panel.example/invite/TOK', expiresAt: '2030-01-03T10:00:00Z' };
      },
      'DELETE /team/invitations/i1': () => {
        pending = [];
        return null;
      },
    });
    renderWithStore(<TeamPage />, api, as('owner'));
    await screen.findByText('Ali');
    await userEvent.click(screen.getByRole('button', { name: 'Havola yaratish' }));
    expect(await screen.findByDisplayValue('https://panel.example/invite/TOK')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ role: 'operator' });
    expect(await screen.findByText('Kutilayotgan takliflar')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Bekor qilish' }));
    await waitFor(() => expect(screen.queryByText('Kutilayotgan takliflar')).toBeNull());
  });
});

describe('inbox: who answered', () => {
  it('shows the staff member\'s name on their reply', async () => {
    const { ChatPanel } = await import('@/features/inbox/ChatPanel');
    const { conv, msg } = await import('./helpers');
    const { inboxActions } = await import('@/features/inbox/inboxSlice');
    const { api } = fakeApi({
      'GET /conversations/c1/messages': () => ({
        items: [
          msg({ id: 'o1', seq: 1, direction: 'out', sentBy: 'agent', status: 'sent', text: 'Salom', sentByName: 'Nodira' }),
          msg({ id: 'o2', seq: 2, direction: 'out', sentBy: 'agent', status: 'sent', text: 'Telefondan', via: 'channel_app' }),
          msg({ id: 'o3', seq: 3, direction: 'out', sentBy: 'ai', status: 'sent', text: 'AI javobi' }),
        ],
        hasMore: false,
      }),
      'POST /conversations/c1/read': () => ({ ...conv({ id: 'c1' }) }),
    });
    renderWithStore(<ChatPanel />, api, (s) => {
      s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
      s.dispatch(inboxActions.conversationUpdated(conv({ id: 'c1' })));
      s.dispatch(inboxActions.select('c1'));
    });
    await screen.findByText('Salom');
    expect(screen.getByText('Nodira')).toBeInTheDocument();
    expect(screen.getByText('Operator (telefondan)')).toBeInTheDocument();
    expect(screen.getByText('AI javobi').closest('.bubble')).toHaveTextContent('AI');
  });
});

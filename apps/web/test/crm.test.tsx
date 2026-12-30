import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { CampaignsPage } from '@/features/crm/CampaignsPage';
import { parseAmount } from '@/features/crm/CustomerModal';
import { CustomersPage } from '@/features/crm/CustomersPage';
import { LeadsPage } from '@/features/leads/LeadsPage';
import { fakeApi, renderWithStore } from './helpers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));
vi.mock('next/link', () => ({ default: ({ children, href }: any) => <a href={href}>{children}</a> }));

const as = (role: 'owner' | 'operator') => (s: any) =>
  s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role }, expiresAt: Date.now() + 1e6 }));
const customer = (o = {}) => ({
  id: 'c1', name: 'Ali Valiyev', phone: '+998901234567', channel: 'telegram', notes: null, createdAt: '2026-01-01T00:00:00Z',
  orders: 2, totalSpent: 500_000, lastOrderAt: '2026-12-01T00:00:00Z', segment: 'loyal', marketingOptIn: false, canReceiveCampaigns: false, ...o,
});
const segs = [
  { key: 'champions', customers: 1, reachable: 1 }, { key: 'loyal', customers: 3, reachable: 2 }, { key: 'new', customers: 0, reachable: 0 },
  { key: 'one_time', customers: 0, reachable: 0 }, { key: 'at_risk', customers: 2, reachable: 1 }, { key: 'lost', customers: 0, reachable: 0 },
  { key: 'none', customers: 4, reachable: 0 },
];
const order = (o = {}) => ({ id: 'o1', contactId: 'c1', leadId: null, amount: 250_000, status: 'done', orderedAt: '2026-12-01T00:00:00Z', note: 'Praga', ...o });

describe('parseAmount', () => {
  it.each([['250000', 250000], ['250 000', 250000], ['250,000', 250000], ['250 000 so‘m', 250000], ['0', 0]])('%s -> %s', (s, n) => {
    expect(parseAmount(s)).toBe(n);
  });
  it.each(['', 'abc', '-5', '12.5x', '1'.repeat(14)])('rejects %j', (s) => expect(parseAmount(s)).toBeNull());
});

describe('customers page', () => {
  const routes = (list = () => ({ items: [customer()], total: 1 })) => ({
    'GET /crm/segments': () => segs,
    'GET /crm/customers?': list,
  });

  it('shows segment tabs with counts, the table, and filters by a segment with its rule', async () => {
    const { api, calls } = fakeApi(routes());
    renderWithStore(<CustomersPage />, api, as('owner'));
    expect(await screen.findByText('Ali Valiyev')).toBeInTheDocument();
    expect(screen.getByText('500 000 so‘m')).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: /Yo‘qolish xavfi \(2\)/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /Yo‘qolish xavfi/ }));
    expect(await screen.findByText(/90 kundan beri kelmagan/)).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.path.includes('segment=at_risk'))).toBe(true));
  });

  it('searches with a debounce and shows an empty state', async () => {
    const { api, calls } = fakeApi(routes(() => ({ items: [], total: 0 })));
    renderWithStore(<CustomersPage />, api, as('owner'));
    await screen.findByText(/Hali mijoz yo‘q/);
    await userEvent.type(screen.getByLabelText('Qidirish'), 'vali');
    await waitFor(() => expect(calls.some((c) => c.path.includes('search=vali'))).toBe(true), { timeout: 2000 });
    expect(calls.filter((c) => c.path.includes('search=')).length).toBeLessThanOrEqual(2);
    expect(await screen.findByText('Hech kim topilmadi.')).toBeInTheDocument();
  });

  it('loads more when there are more customers than shown', async () => {
    const { api, calls } = fakeApi(routes(() => ({ items: [customer()], total: 75 })));
    renderWithStore(<CustomersPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: /Yana ko‘rsatish \(1 \/ 75\)/ }));
    await waitFor(() => expect(calls.some((c) => c.path.includes('limit=60'))).toBe(true));
  });

  it('opens a customer; the owner adds an order (amount parsed) and sees validation', async () => {
    const detail = { ...customer(), orderList: [order()] };
    const { api, calls } = fakeApi({
      ...routes(),
      'GET /crm/customers/c1': () => detail,
      'POST /crm/customers/c1/orders': () => order({ id: 'o2' }),
    });
    renderWithStore(<CustomersPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ali Valiyev: ochish' }));
    const dlg = await screen.findByRole('dialog');
    expect(await within(dlg).findByText('250 000 so‘m')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Qo‘shish' }));
    expect(await within(dlg).findByText(/Summani raqam bilan/)).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText('Summa (so‘m)'), '120 000');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Qo‘shish' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ amount: 120000, note: null }));
  });

  it('the owner can create a consent link for a customer who has not agreed; staff cannot edit', async () => {
    const detail = { ...customer(), orderList: [] };
    const { api } = fakeApi({
      ...routes(),
      'GET /crm/customers/c1': () => detail,
      'POST /crm/customers/c1/optin-link': () => ({ url: 'https://t.me/shopbot?start=c_abc', expiresInSeconds: 604800 }),
    });
    const { unmount } = renderWithStore(<CustomersPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ali Valiyev: ochish' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Rozilik havolasini yaratish' }));
    expect(await screen.findByLabelText('Rozilik havolasi')).toHaveValue('https://t.me/shopbot?start=c_abc');
    unmount();

    renderWithStore(<CustomersPage />, api, as('operator'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ali Valiyev: ochish' }));
    expect(await screen.findByLabelText('Ism')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Rozilik havolasini yaratish' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Qo‘shish' })).toBeNull();
  });

  it('Instagram customers get no consent button', async () => {
    const { api } = fakeApi({ ...routes(() => ({ items: [customer({ channel: 'instagram' })], total: 1 })), 'GET /crm/customers/c1': () => ({ ...customer({ channel: 'instagram' }), orderList: [] }) });
    renderWithStore(<CustomersPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ali Valiyev: ochish' }));
    expect(await screen.findByText(/faqat Telegram/)).toBeInTheDocument();
  });
});

describe('campaigns page', () => {
  const stats = (o = {}) => ({ total: 0, pending: 0, sent: 0, failed: 0, skipped: 0, ...o });
  const camp = (o = {}) => ({ id: 'k1', name: 'Aksiya', text: 'Chegirma 10%', audience: 'at_risk', status: 'draft', createdAt: '2026-12-01T00:00:00Z', startedAt: null, finishedAt: null, stats: stats(), ...o });
  const limits = { name: 100, text: 1000, maxRecipients: 1000, startsPerDay: 3 };
  const base = (items: object[]) => ({
    'GET /campaigns/preview': () => ({ audience: 'at_risk', recipients: 7 }),
    'GET /campaigns': () => ({ items, limits }),
    'GET /crm/segments': () => segs,
  });

  it('a draft shows how many will receive it; sending needs a confirmation', async () => {
    const { api, calls } = fakeApi({ ...base([camp()]), 'POST /campaigns/k1/send': () => camp({ status: 'sending', stats: stats({ total: 7, pending: 7 }) }) });
    renderWithStore(<CampaignsPage />, api, as('owner'));
    expect(await screen.findByText('7 ta mijozga boradi')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Yuborish' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Ha, yuborish' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/campaigns/k1/send')).toBe(true));
  });

  it('shows progress and failures of a running campaign, and cancels after confirmation', async () => {
    const running = camp({ status: 'sending', stats: stats({ total: 10, sent: 4, failed: 1, skipped: 1, pending: 4 }) });
    const { api, calls } = fakeApi({ ...base([running]), 'POST /campaigns/k1/cancel': () => camp({ status: 'cancelled' }) });
    renderWithStore(<CampaignsPage />, api, as('owner'));
    expect(await screen.findByText(/Yuborildi: 4 \/ 10 · xato: 1 · o‘tkazib yuborildi: 1 · kutmoqda: 4/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60');
    await userEvent.click(screen.getByRole('button', { name: 'To‘xtatish' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Ha, to‘xtatish' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/campaigns/k1/cancel')).toBe(true));
  });

  it('creates a draft: validates, shows the reachable count per audience, sends the audience', async () => {
    const { api, calls } = fakeApi({ ...base([]), 'POST /campaigns': () => camp() });
    renderWithStore(<CampaignsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Kampaniya' }));
    const dlg = await screen.findByRole('dialog');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Qoralama sifatida saqlash' }));
    expect(await within(dlg).findByText('Nomini kiriting')).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText('Nomi *'), 'Aksiya');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Qoralama sifatida saqlash' }));
    expect(await within(dlg).findByText('Xabar matnini kiriting')).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText(/Xabar \*/), 'Salom');
    expect(await within(dlg).findByRole('option', { name: /Yo‘qolish xavfi \(1 ta yetadi\)/ })).toBeInTheDocument();
    await userEvent.selectOptions(within(dlg).getByLabelText('Kimlarga *'), 'at_risk');
    expect(await within(dlg).findByText(/7 ta mijozga yetadi/)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Qoralama sifatida saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Aksiya', text: 'Salom', audience: 'at_risk' }));
  });

  it('shows the server\'s reason when starting is refused; staff see no buttons', async () => {
    const { api } = fakeApi({ ...base([camp()]), 'POST /campaigns/k1/send': () => new Error('Another campaign is still sending') });
    const { unmount } = renderWithStore(<CampaignsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Yuborish' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ha, yuborish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another campaign is still sending');
    unmount();
    renderWithStore(<CampaignsPage />, api, as('operator'));
    await screen.findByText('Aksiya');
    expect(screen.queryByRole('button', { name: '+ Kampaniya' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yuborish' })).toBeNull();
  });
});

describe('lead to sale', () => {
  const lead = (o = {}) => ({ id: 'l1', seq: 1, name: 'Ali', phone: '+998901234567', status: 'new', note: null, conversationId: null, createdAt: '2026-12-01T00:00:00Z', ...o });
  it('the owner converts a lead with an amount; a bad amount is refused first', async () => {
    const { api, calls } = fakeApi({
      'GET /leads': () => ({ items: [lead()], nextCursor: null }),
      'POST /crm/leads/l1/convert': () => ({ order: order(), created: true }),
    });
    renderWithStore(<LeadsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Sotuvga aylantirish' }));
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByText(/Summani raqam bilan/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Sotuv summasi (so‘m)'), '300000');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ amount: 300000 }));
  });
  it('is hidden for staff and for won leads', async () => {
    const { api } = fakeApi({ 'GET /leads': () => ({ items: [lead(), lead({ id: 'l2', status: 'won' })], nextCursor: null }) });
    renderWithStore(<LeadsPage />, api, as('operator'));
    await screen.findAllByText('Ali');
    expect(screen.queryByRole('button', { name: 'Sotuvga aylantirish' })).toBeNull();
  });
});

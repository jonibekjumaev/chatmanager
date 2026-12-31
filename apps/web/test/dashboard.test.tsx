import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { DashboardPage } from '@/features/analytics/DashboardPage';
import { fakeApi, renderWithStore } from './helpers';

const owner = (s: any) => s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
const summary = (over = {}) => ({
  days: 7,
  since: '2026-01-01T00:00:00.000Z',
  leads: { count: 6, previous: 4 },
  conversations: { count: 20, previous: 0 },
  aiResolved: { count: 15, of: 20, percent: 75 },
  afterHours: { configured: true, messages: 9, conversations: 4, hours: '9:00–18:00' },
  orders: { count: 2, previous: 1, revenue: 350000, leadConversionPercent: 33 },
  leadRate: { ai: { chats: 15, leads: 3, percent: 20 }, human: { chats: 5, leads: 3, percent: 60 } },
  byDay: [
    { date: '2026-01-06', telegram: 3, instagram: 1 },
    { date: '2026-01-07', telegram: 5, instagram: 0 },
  ],
  topProducts: [{ id: 'p1', name: 'Praga tort', isAvailable: true, asked: 7, leads: 3, orders: 2 }],
  missing: [{ query: 'velosiped', asked: 3 }],
  soldOut: [{ id: 'p2', name: 'Medovik', asked: 5 }],
  newLeads: [{ id: 'l1', name: 'Ali', phone: '+998901234567', product: 'Praga tort', createdAt: '2026-01-07T10:00:00.000Z' }],
  recent: [{ id: 'c1', channel: 'telegram', mode: 'human', name: 'Vali', lastMessageText: 'salom', lastMessageAt: '2026-01-07T10:00:00.000Z', handoffReason: 'Shikoyat' }],
  ...over,
});
const subRoute = { 'GET /subscription': () => ({ plan: 'trial', state: 'trial', active: true, endsAt: '2026-02-01T00:00:00.000Z', daysLeft: 9, tokens: { month: '2026-01', used: 250, limit: 1000 } }) };
const stat = (name: string) => screen.getByRole('group', { name });

describe('dashboard', () => {
  it('shows the cards with changes against the previous period', async () => {
    const { api } = fakeApi({ ...subRoute, 'GET /analytics/summary?days=7': () => summary() });
    renderWithStore(<DashboardPage />, api, owner);
    await screen.findByRole('group', { name: 'Yangi lead’lar' });
    expect(within(stat('Yangi lead’lar')).getByText('6')).toBeInTheDocument();
    expect(within(stat('Yangi lead’lar')).getByText('+50% (oldin: 4)')).toBeInTheDocument();
    expect(within(stat('Suhbatlar')).getByText('oldingi davrda 0 edi')).toBeInTheDocument();
    expect(within(stat('AI o‘zi hal qildi')).getByText('75%')).toBeInTheDocument();
    expect(within(stat('Ish vaqtidan tashqari')).getByText('9')).toBeInTheDocument();
    expect(within(stat('Buyurtmalar')).getByText(/350 000 so‘m · lead → buyurtma 33%/)).toBeInTheDocument();
    expect(within(stat('Lead’ga aylanish')).getByText(/AI: 3\/15 · odam qo‘shilgan: 3\/5 \(60%\)/)).toBeInTheDocument();
  });

  it('shows the plan, days left and AI budget used', async () => {
    const { api } = fakeApi({ ...subRoute, 'GET /analytics/summary?days=7': () => summary() });
    renderWithStore(<DashboardPage />, api, owner);
    const line = await screen.findByLabelText('Tarif');
    expect(line).toHaveTextContent('Sinov: 9 kun qoldi');
    expect(line).toHaveTextContent('AI limiti bu oy: 25%');
  });

  it('asks to set working hours when they are not a clear range', async () => {
    const { api } = fakeApi({ ...subRoute, 'GET /analytics/summary?days=7': () => summary({ afterHours: { configured: false, messages: 0, conversations: 0, hours: null } }) });
    renderWithStore(<DashboardPage />, api, owner);
    expect(await screen.findByText(/“9-18” ko‘rinishida/)).toBeInTheDocument();
  });

  it('lists products, gaps, recent chats with handoff reason', async () => {
    const { api } = fakeApi({ ...subRoute, 'GET /analytics/summary?days=7': () => summary() });
    renderWithStore(<DashboardPage />, api, owner);
    expect(await within(await screen.findByRole('region', { name: 'Top mahsulotlar' })).findByText('Praga tort')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Katalogda yo‘q' })).getByText('velosiped')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /Tugagan/ })).getByText('Medovik')).toBeInTheDocument();
    const recent = screen.getByRole('region', { name: 'So‘nggi suhbatlar' });
    expect(within(recent).getByText('Operator')).toBeInTheDocument();
    expect(within(recent).getByText('Sabab: Shikoyat')).toBeInTheDocument();
  });

  it('switches the period', async () => {
    const { api, calls } = fakeApi({
      ...subRoute,
      'GET /analytics/summary?days=7': () => summary(),
      'GET /analytics/summary?days=1': () => summary({ days: 1, leads: { count: 1, previous: 0 } }),
    });
    renderWithStore(<DashboardPage />, api, owner);
    await screen.findByRole('group', { name: 'Yangi lead’lar' });
    await userEvent.click(screen.getByRole('tab', { name: 'Bugun' }));
    await waitFor(() => expect(calls.some((c) => c.path.includes('days=1'))).toBe(true));
  });

  it('marks a new lead as an order with its amount', async () => {
    const { api, calls } = fakeApi({
      ...subRoute,
      'GET /analytics/summary?days=7': () => summary(),
      'POST /crm/leads/l1/convert': () => ({ order: { id: 'o1' }, created: true }),
    });
    renderWithStore(<DashboardPage />, api, owner);
    await userEvent.click(await screen.findByRole('button', { name: 'Buyurtma bo‘ldi' }));
    await userEvent.type(screen.getByLabelText('Sotuv summasi (so‘m)'), 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Summani raqam bilan');
    await userEvent.clear(screen.getByLabelText('Sotuv summasi (so‘m)'));
    await userEvent.type(screen.getByLabelText('Sotuv summasi (so‘m)'), '250000');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ amount: 250000 }));
  });

  it('shows an error with retry', async () => {
    const { api } = fakeApi({ ...subRoute, 'GET /analytics/summary': () => { throw { status: 500, message: 'boom' }; } });
    renderWithStore(<DashboardPage />, api, owner);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Qayta urinish' })).toBeInTheDocument();
  });
});

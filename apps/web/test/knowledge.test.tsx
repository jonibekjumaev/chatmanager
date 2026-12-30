import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { AgentPage } from '@/features/agent/AgentPage';
import { KnowledgePage } from '@/features/knowledge/KnowledgePage';
import { emptyConfig, normalize, validate } from '@/features/agent/agentConfig';
import { fakeApi, renderWithStore } from './helpers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));

const as = (role: 'owner' | 'operator') => (s: any) =>
  s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role }, expiresAt: Date.now() + 1e6 }));
const limits = { title: 120, content: 1500, perShop: 100 };
const item = (o = {}) => ({ id: 'k1', title: 'Yetkazib berish', content: 'Termiz bo‘ylab 20 000 so‘m', updatedAt: '2026-12-22T00:00:00Z', ...o });

describe('knowledge page', () => {
  it('lists entries and explains the empty state', async () => {
    const { api } = fakeApi({ 'GET /knowledge': () => ({ items: [], limits }) });
    renderWithStore(<KnowledgePage />, api, as('owner'));
    expect(await screen.findByText(/Hali yozuv yo‘q/)).toBeInTheDocument();
  });

  it('the owner adds an entry (trimmed) and the list refreshes', async () => {
    let items = [] as ReturnType<typeof item>[];
    const { api, calls } = fakeApi({
      'GET /knowledge': () => ({ items, limits }),
      'POST /knowledge': (_p, body) => {
        items = [item({ ...(body as object) })];
        return items[0];
      },
    });
    renderWithStore(<KnowledgePage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Yozuv' }));
    await userEvent.type(screen.getByLabelText('Sarlavha *'), '  Yetkazib berish ');
    await userEvent.type(screen.getByLabelText(/Matn \*/), 'Bepul');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await screen.findByRole('heading', { name: 'Yetkazib berish' });
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ title: 'Yetkazib berish', content: 'Bepul' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('validates before sending and shows the server error', async () => {
    const { api, calls } = fakeApi({ 'GET /knowledge': () => ({ items: [], limits }), 'POST /knowledge': () => new Error('At most 100 entries') });
    renderWithStore(<KnowledgePage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Yozuv' }));
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sarlavhani kiriting');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.type(screen.getByLabelText('Sarlavha *'), 'A');
    await userEvent.type(screen.getByLabelText(/Matn \*/), 'B');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByText('At most 100 entries')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument(); // stays open so nothing typed is lost
  });

  it('edits and deletes only after confirmation', async () => {
    const { api, calls } = fakeApi({
      'GET /knowledge': () => ({ items: [item()], limits }),
      'PUT /knowledge/k1': () => item({ content: 'Yangi' }),
      'DELETE /knowledge/k1': () => null,
    });
    renderWithStore(<KnowledgePage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Tahrirlash' }));
    const box = screen.getByLabelText(/Matn \*/);
    await userEvent.clear(box);
    await userEvent.type(box, 'Yangi');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ title: 'Yetkazib berish', content: 'Yangi' }));
    await userEvent.click(await screen.findByRole('button', { name: 'O‘chirish' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Ha, o‘chirish' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/knowledge/k1')).toBe(true));
  });

  it('staff can read but see no edit buttons', async () => {
    const { api } = fakeApi({ 'GET /knowledge': () => ({ items: [item()], limits }) });
    renderWithStore(<KnowledgePage />, api, as('operator'));
    await screen.findByText('Yetkazib berish');
    expect(screen.queryByRole('button', { name: '+ Yozuv' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tahrirlash' })).toBeNull();
  });

  it('shows a load error with a retry', async () => {
    const { api } = fakeApi({ 'GET /knowledge': () => new Error('Serverga ulanib bo‘lmadi') });
    renderWithStore(<KnowledgePage />, api, as('owner'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Serverga');
    expect(screen.getByRole('button', { name: 'Qayta urinish' })).toBeInTheDocument();
  });
});

describe('auto-return setting', () => {
  const cfg = (o = {}) => ({
    businessName: 'Termiz Tort', tone: null, languages: ['uz', 'ru'], rules: [], handoffConditions: [], workingHours: null,
    script: null, forbidden: [], autoReturnMinutes: null, version: 2, ...o,
  });
  const routes = (put?: (b: unknown) => unknown) => ({
    'GET /agent-config': () => cfg(),
    'GET /agent-config/usage': () => ({ month: '2026-12', used: 1, limit: 100 }),
    'GET /notify-settings': () => ({ channel: 'telegram', phone: null, telegramConnected: true, botConfigured: true, canLink: true }),
    'GET /notify-settings/history': () => ({ items: [] }),
    ...(put ? { 'PUT /agent-config': (_p: string, b: unknown) => put(b) } : {}),
  });

  it('is off by default; turning it on shows minutes, and it is saved as a number', async () => {
    const { api, calls } = fakeApi(routes((b) => cfg({ ...(b as object), version: 3 })));
    renderWithStore(<AgentPage />, api, as('owner'));
    const box = await screen.findByLabelText(/jim qolsa/);
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    const mins = screen.getByLabelText(/Necha daqiqa/);
    expect(mins).toHaveValue(30);
    await userEvent.clear(mins);
    await userEvent.type(mins, '45');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ autoReturnMinutes: 45 }));
  });

  it('unchecking sends null', async () => {
    const { api, calls } = fakeApi({ ...routes((b) => cfg(b as object)), 'GET /agent-config': () => cfg({ autoReturnMinutes: 60 }) });
    renderWithStore(<AgentPage />, api, as('owner'));
    const box = await screen.findByLabelText(/jim qolsa/);
    expect(box).toBeChecked();
    await userEvent.click(box);
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ autoReturnMinutes: null }));
  });

  it('validate allows null and 5..1440 whole minutes only; missing value counts as off', () => {
    const v = (m: number | null | undefined) => validate({ ...emptyConfig(), businessName: 'x', autoReturnMinutes: m as never });
    expect(v(null)).toBeNull();
    expect(v(undefined)).toBeNull();
    expect(v(5)).toBeNull();
    expect(v(1440)).toBeNull();
    for (const bad of [4, 1441, 0, -3, 10.5, NaN]) expect(v(bad)).toMatch(/Avtomatik qaytarish/);
    expect(normalize({ ...emptyConfig(), autoReturnMinutes: undefined as never }).autoReturnMinutes).toBeNull();
  });
});

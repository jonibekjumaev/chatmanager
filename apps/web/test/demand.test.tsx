import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { DemandPage } from '@/features/analytics/DemandPage';
import { fakeApi, renderWithStore } from './helpers';

const owner = (s: any) => s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
const report = (over = {}) => ({
  days: 30,
  since: '2026-01-01T00:00:00.000Z',
  funnel: { asked: 10, leads: 4, orders: 2 },
  top: [{ id: 'p1', name: 'Praga tort', isAvailable: true, asked: 7, leads: 3, orders: 2 }],
  missing: [{ query: 'velosiped', asked: 3, lastAt: '2026-01-02T00:00:00.000Z' }],
  soldOut: [{ id: 'p2', name: 'Medovik', isAvailable: false, asked: 5, leads: 0, orders: 0 }],
  ...over,
});

describe('demand page', () => {
  it('shows funnel, top products, missing and sold-out lists', async () => {
    const { api } = fakeApi({ 'GET /analytics/demand?days=30': () => report() });
    renderWithStore(<DemandPage />, api, owner);
    const funnel = await screen.findByRole('region', { name: 'Voronka' });
    expect(within(funnel).getByText('4 ta mijoz · 40%')).toBeInTheDocument();
    expect(within(funnel).getByText('2 ta mijoz · 20%')).toBeInTheDocument();
    const top = screen.getByRole('region', { name: /Eng ko‘p so‘ralgan/ });
    expect(within(top).getByText('Praga tort')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /Katalogda yo‘q/ })).getByText('velosiped')).toBeInTheDocument();
    const sold = screen.getByRole('region', { name: /Tugagan/ });
    expect(within(sold).getByText('Medovik')).toBeInTheDocument();
    expect(within(sold).getByText('tugagan')).toBeInTheDocument();
  });

  it('switches the period', async () => {
    const { api, calls } = fakeApi({
      'GET /analytics/demand?days=30': () => report(),
      'GET /analytics/demand?days=7': () => report({ days: 7, funnel: { asked: 1, leads: 0, orders: 0 } }),
    });
    renderWithStore(<DemandPage />, api, owner);
    await screen.findByRole('region', { name: 'Voronka' });
    await userEvent.click(screen.getByRole('tab', { name: '7 kun' }));
    expect(await screen.findByText('1 ta mijoz · 100%')).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes('days=7'))).toBe(true);
  });

  it('explains an empty period', async () => {
    const { api } = fakeApi({ 'GET /analytics/demand?days=30': () => report({ funnel: { asked: 0, leads: 0, orders: 0 }, top: [], missing: [], soldOut: [] }) });
    renderWithStore(<DemandPage />, api, owner);
    expect(await screen.findByText(/hali so‘rovlar yo‘q/)).toBeInTheDocument();
  });

  it('shows an error with retry', async () => {
    const { api } = fakeApi({ 'GET /analytics/demand': () => { throw { status: 500, message: 'boom' }; } });
    renderWithStore(<DemandPage />, api, owner);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Qayta urinish' })).toBeInTheDocument();
  });
});

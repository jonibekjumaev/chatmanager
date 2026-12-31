import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { SubscriptionBanner } from '@/features/subscription/SubscriptionBanner';
import { fakeApi, renderWithStore } from './helpers';

const owner = (s: any) => s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
const sub = (over = {}) => ({
  plan: 'trial', state: 'trial', active: true, endsAt: '2026-02-01T00:00:00.000Z', daysLeft: 10,
  tokens: { month: '2026-01', used: 100, limit: 1000 },
  ...over,
});

describe('subscription banner', () => {
  it('stays quiet while there is plenty of time', async () => {
    const { api, calls } = fakeApi({ 'GET /subscription': () => sub() });
    renderWithStore(<SubscriptionBanner />, api, owner);
    await vi_waitForCall(calls);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('warns in the last 3 days', async () => {
    const { api } = fakeApi({ 'GET /subscription': () => sub({ daysLeft: 2 }) });
    renderWithStore(<SubscriptionBanner />, api, owner);
    expect(await screen.findByRole('status')).toHaveTextContent('Sinov: 2 kun qoldi');
  });

  it('says clearly that the AI is off when expired', async () => {
    const { api } = fakeApi({ 'GET /subscription': () => sub({ state: 'expired', active: false, daysLeft: 0 }) });
    renderWithStore(<SubscriptionBanner />, api, owner);
    const b = await screen.findByRole('status');
    expect(b).toHaveTextContent('Sinov muddati tugadi');
    expect(b).toHaveTextContent('AI mijozlarga javob bermayapti');
  });

  it('names a paid plan', async () => {
    const { api } = fakeApi({ 'GET /subscription': () => sub({ plan: 'pro', state: 'paid', daysLeft: 1 }) });
    renderWithStore(<SubscriptionBanner />, api, owner);
    expect(await screen.findByRole('status')).toHaveTextContent('Pro tarif: 1 kun qoldi');
  });
});

async function vi_waitForCall(calls: { path: string }[]) {
  const { waitFor } = await import('@testing-library/react');
  await waitFor(() => expect(calls.some((c) => c.path === '/subscription')).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
}

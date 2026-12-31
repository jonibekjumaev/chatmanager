import { describe, expect, it } from 'vitest';
import { subscriptionExpiredMessage } from '../src/notifications/messages';
import { normalizePlan, planTokenLimit, subscriptionOf } from '../src/subscription/subscription';

const now = new Date('2026-03-10T12:00:00Z');
const inDays = (n: number) => new Date(now.getTime() + n * 24 * 3600_000);

describe('subscription', () => {
  it('a trial is active until trial_ends_at and counts days up', () => {
    const s = subscriptionOf({ plan: 'trial', trialEndsAt: inDays(3.2), paidUntil: null }, now);
    expect(s).toMatchObject({ plan: 'trial', state: 'trial', active: true, daysLeft: 4 });
  });

  it('an ended trial is expired and has 0 days', () => {
    const s = subscriptionOf({ plan: 'trial', trialEndsAt: inDays(-1), paidUntil: null }, now);
    expect(s).toMatchObject({ state: 'expired', active: false, daysLeft: 0 });
  });

  it('exactly at the end it is expired', () => {
    expect(subscriptionOf({ plan: 'trial', trialEndsAt: now, paidUntil: null }, now).active).toBe(false);
  });

  it('a paid plan follows paid_until, not the trial date', () => {
    const paid = subscriptionOf({ plan: 'basic', trialEndsAt: inDays(-30), paidUntil: inDays(10) }, now);
    expect(paid).toMatchObject({ plan: 'basic', state: 'paid', active: true, daysLeft: 10 });
    const lapsed = subscriptionOf({ plan: 'pro', trialEndsAt: inDays(30), paidUntil: inDays(-1) }, now);
    expect(lapsed).toMatchObject({ state: 'expired', active: false });
    expect(subscriptionOf({ plan: 'basic', trialEndsAt: inDays(30), paidUntil: null }, now).active).toBe(false);
  });

  it('an unknown plan counts as trial', () => {
    expect(normalizePlan('gold')).toBe('trial');
  });

  it('pro gets more tokens; unlimited stays unlimited', () => {
    expect(planTokenLimit('trial', 1000)).toBe(1000);
    expect(planTokenLimit('basic', 1000)).toBe(1000);
    expect(planTokenLimit('pro', 1000)).toBe(3000);
    expect(planTokenLimit('pro', 0)).toBe(0);
  });

  it('the expiry message names the shop (escaped) and what ended', () => {
    expect(subscriptionExpiredMessage('A<b>', true)).toContain('A&lt;b&gt;');
    expect(subscriptionExpiredMessage('A', true)).toContain('sinov muddati');
    expect(subscriptionExpiredMessage('A', false)).toContain('obuna muddati');
  });
});

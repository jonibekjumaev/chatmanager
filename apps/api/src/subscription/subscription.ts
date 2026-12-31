export const PLANS = ['trial', 'basic', 'pro'] as const;
export type Plan = (typeof PLANS)[number];
export const TRIAL_DAYS = 14;
const DAY = 24 * 3600_000;

export const normalizePlan = (p: string): Plan => ((PLANS as readonly string[]).includes(p) ? (p as Plan) : 'trial');

export interface SubscriptionInput {
  plan: string;
  trialEndsAt: Date;
  paidUntil: Date | null;
}
export interface Subscription {
  plan: Plan;
  /** trial = on a free trial, paid = a paid period is running, expired = the AI is off. */
  state: 'trial' | 'paid' | 'expired';
  /** May the AI answer customers? */
  active: boolean;
  /** When the current period ends (trial end or paid end). */
  endsAt: Date;
  /** Whole days left, rounded up; 0 when expired. */
  daysLeft: number;
}

/**
 * The one place that decides if a shop may use the AI.
 * - trial: until trial_ends_at.
 * - basic / pro: until paid_until. If paid_until is missing or passed, it is expired. The trial
 *   does not come back after a paid period ended.
 */
export function subscriptionOf(t: SubscriptionInput, now = new Date()): Subscription {
  const plan = normalizePlan(t.plan);
  const endsAt = plan === 'trial' ? t.trialEndsAt : (t.paidUntil ?? new Date(0));
  const active = endsAt.getTime() > now.getTime();
  return {
    plan,
    state: !active ? 'expired' : plan === 'trial' ? 'trial' : 'paid',
    active,
    endsAt,
    daysLeft: active ? Math.ceil((endsAt.getTime() - now.getTime()) / DAY) : 0,
  };
}

/**
 * Monthly AI token budget by plan. NOT final numbers: a guess to be tuned with the real cost of the
 * pilot shop. `base` is the server default (AI_MONTHLY_TOKEN_LIMIT). 0 means unlimited.
 */
export function planTokenLimit(plan: Plan, base: number): number {
  if (base === 0) return 0;
  return plan === 'pro' ? base * 3 : base;
}

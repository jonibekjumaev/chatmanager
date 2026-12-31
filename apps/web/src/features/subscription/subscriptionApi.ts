import { baseApi } from '@/store/baseApi';

export interface SubscriptionInfo {
  plan: 'trial' | 'basic' | 'pro';
  state: 'trial' | 'paid' | 'expired';
  active: boolean;
  endsAt: string;
  daysLeft: number;
  tokens: { month: string; used: number; limit: number };
}

export const subscriptionApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getSubscription: build.query<SubscriptionInfo, void>({ query: () => ({ url: '/subscription' }) }),
  }),
});
export const { useGetSubscriptionQuery } = subscriptionApi;

export const PLAN_LABEL: Record<SubscriptionInfo['plan'], string> = { trial: 'Sinov', basic: 'Asosiy', pro: 'Pro' };

/** "Sinov: 5 kun qoldi", "Asosiy tarif: 12 kun qoldi", "Muddat tugadi". */
export function subscriptionText(s: SubscriptionInfo, t: (key: string, vars?: Record<string, string | number>) => string = (k, v) => k.replace(/\{(\w+)\}/g, (m, n) => String(v?.[n] ?? m))): string {
  if (!s.active) return s.plan === 'trial' ? t('Sinov muddati tugadi') : t('Obuna muddati tugadi');
  return s.plan === 'trial'
    ? t('Sinov: {n} kun qoldi', { n: s.daysLeft })
    : t('{plan} tarif: {n} kun qoldi', { plan: t(PLAN_LABEL[s.plan]), n: s.daysLeft });
}

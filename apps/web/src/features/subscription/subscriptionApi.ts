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
export function subscriptionText(s: SubscriptionInfo): string {
  if (!s.active) return s.plan === 'trial' ? 'Sinov muddati tugadi' : 'Obuna muddati tugadi';
  return s.plan === 'trial' ? `Sinov: ${s.daysLeft} kun qoldi` : `${PLAN_LABEL[s.plan]} tarif: ${s.daysLeft} kun qoldi`;
}

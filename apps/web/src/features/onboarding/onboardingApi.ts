import { baseApi } from '@/store/baseApi';

export type StepKey = 'owner_telegram' | 'business' | 'catalog' | 'agent';
export interface Onboarding {
  dismissed: boolean;
  complete: boolean;
  botUsername: string | null;
  steps: { key: StepKey; done: boolean }[];
}

export const onboardingApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getOnboarding: build.query<Onboarding, void>({
      query: () => ({ url: '/onboarding' }),
      providesTags: ['Onboarding'],
    }),
    setDismissed: build.mutation<Onboarding, boolean>({
      query: (dismissed) => ({ url: '/onboarding/dismiss', method: dismissed ? 'POST' : 'DELETE' }),
      invalidatesTags: ['Onboarding'],
    }),
  }),
});
export const { useGetOnboardingQuery, useSetDismissedMutation } = onboardingApi;

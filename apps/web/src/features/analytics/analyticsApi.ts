import { baseApi } from '@/store/baseApi';

export interface DemandProduct { id: string; name: string; isAvailable: boolean; asked: number; leads: number; orders: number }
export interface DemandReport {
  days: number;
  since: string;
  funnel: { asked: number; leads: number; orders: number };
  top: DemandProduct[];
  missing: { query: string; asked: number; lastAt: string }[];
  soldOut: DemandProduct[];
}

export const analyticsApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getDemand: build.query<DemandReport, number>({ query: (days) => ({ url: `/analytics/demand?days=${days}` }) }),
  }),
});
export const { useGetDemandQuery } = analyticsApi;

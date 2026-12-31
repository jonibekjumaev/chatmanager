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

export interface DashboardSummary {
  days: number;
  since: string;
  leads: { count: number; previous: number };
  conversations: { count: number; previous: number };
  aiResolved: { count: number; of: number; percent: number | null };
  afterHours: { configured: boolean; messages: number; conversations: number; hours: string | null };
  orders: { count: number; previous: number; revenue: number; leadConversionPercent: number | null };
  leadRate: { ai: { chats: number; leads: number; percent: number | null }; human: { chats: number; leads: number; percent: number | null } };
  byDay: { date: string; telegram: number; instagram: number }[];
  topProducts: DemandProduct[];
  missing: { query: string; asked: number }[];
  soldOut: { id: string; name: string; asked: number }[];
  newLeads: { id: string; name: string; phone: string; product: string | null; createdAt: string }[];
  recent: { id: string; channel: string; mode: string; name: string | null; lastMessageText: string | null; lastMessageAt: string | null; handoffReason: string | null }[];
}

export const analyticsApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    getSummary: build.query<DashboardSummary, number>({
      query: (days) => ({ url: `/analytics/summary?days=${days}` }),
      providesTags: ['Dashboard'],
    }),
    getDemand: build.query<DemandReport, number>({ query: (days) => ({ url: `/analytics/demand?days=${days}` }) }),
  }),
});
export const { useGetDemandQuery, useGetSummaryQuery } = analyticsApi;

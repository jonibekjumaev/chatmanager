import { baseApi } from '@/store/baseApi';
import type { Lead, LeadStatus, Page } from '@/lib/types';

export const leadsApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    listLeads: build.infiniteQuery<Page<Lead>, { status?: LeadStatus }, string>({
      infiniteQueryOptions: {
        initialPageParam: '',
        getNextPageParam: (last) => last.nextCursor ?? undefined,
      },
      query: ({ queryArg, pageParam }) => {
        const p = new URLSearchParams({ limit: '30' });
        if (queryArg.status) p.set('status', queryArg.status);
        if (pageParam) p.set('cursor', pageParam);
        return { url: `/leads?${p}` };
      },
      providesTags: ['Leads'],
    }),
    updateLead: build.mutation<Lead, { id: string; status?: LeadStatus; note?: string | null }>({
      query: ({ id, ...body }) => ({ url: `/leads/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Leads'],
    }),
  }),
});
export const { useListLeadsInfiniteQuery, useUpdateLeadMutation } = leadsApi;

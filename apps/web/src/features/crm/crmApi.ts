import { baseApi } from '@/store/baseApi';
import type { Audience, Campaign, Customer, CustomerDetail, Order, OrderStatus, SegmentKey, SegmentSummary } from '@/lib/types';

export interface OrderInput {
  amount: number;
  status?: OrderStatus;
  note?: string | null;
}

export const crmApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    segments: build.query<SegmentSummary[], void>({ query: () => ({ url: '/crm/segments' }), providesTags: ['Customers'] }),
    listCustomers: build.query<{ items: Customer[]; total: number }, { search?: string; segment?: SegmentKey; limit: number }>({
      query: ({ search, segment, limit }) => {
        const p = new URLSearchParams({ limit: String(limit) });
        if (search) p.set('search', search);
        if (segment) p.set('segment', segment);
        return { url: `/crm/customers?${p}` };
      },
      providesTags: ['Customers'],
    }),
    getCustomer: build.query<CustomerDetail, string>({ query: (id) => ({ url: `/crm/customers/${id}` }), providesTags: ['Customers'] }),
    updateCustomer: build.mutation<CustomerDetail, { id: string; name?: string | null; phone?: string | null; notes?: string | null }>({
      query: ({ id, ...body }) => ({ url: `/crm/customers/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Customers'],
    }),
    addOrder: build.mutation<Order, { customerId: string } & OrderInput>({
      query: ({ customerId, ...body }) => ({ url: `/crm/customers/${customerId}/orders`, method: 'POST', body }),
      invalidatesTags: ['Customers'],
    }),
    updateOrder: build.mutation<Order, { id: string } & Partial<OrderInput>>({
      query: ({ id, ...body }) => ({ url: `/crm/orders/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Customers'],
    }),
    deleteOrder: build.mutation<null, string>({
      query: (id) => ({ url: `/crm/orders/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Customers'],
    }),
    optinLink: build.mutation<{ url: string; expiresInSeconds: number }, string>({
      query: (id) => ({ url: `/crm/customers/${id}/optin-link`, method: 'POST' }),
    }),
    convertLead: build.mutation<{ order: Order; created: boolean }, { id: string; amount: number }>({
      query: ({ id, amount }) => ({ url: `/crm/leads/${id}/convert`, method: 'POST', body: { amount } }),
      invalidatesTags: ['Customers', 'Leads', 'Dashboard'],
    }),

    listCampaigns: build.query<{ items: Campaign[]; limits: { name: number; text: number; maxRecipients: number; startsPerDay: number } }, void>({
      query: () => ({ url: '/campaigns' }),
      providesTags: ['Campaigns'],
    }),
    previewCampaign: build.query<{ audience: Audience; recipients: number }, Audience>({
      query: (audience) => ({ url: `/campaigns/preview?audience=${audience}` }),
      providesTags: ['Customers'],
    }),
    createCampaign: build.mutation<Campaign, { name: string; text: string; audience: Audience }>({
      query: (body) => ({ url: '/campaigns', method: 'POST', body }),
      invalidatesTags: ['Campaigns'],
    }),
    sendCampaign: build.mutation<Campaign, string>({
      query: (id) => ({ url: `/campaigns/${id}/send`, method: 'POST' }),
      invalidatesTags: ['Campaigns'],
    }),
    cancelCampaign: build.mutation<Campaign, string>({
      query: (id) => ({ url: `/campaigns/${id}/cancel`, method: 'POST' }),
      invalidatesTags: ['Campaigns'],
    }),
    deleteCampaign: build.mutation<null, string>({
      query: (id) => ({ url: `/campaigns/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Campaigns'],
    }),
  }),
});
export const {
  useSegmentsQuery,
  useListCustomersQuery,
  useGetCustomerQuery,
  useUpdateCustomerMutation,
  useAddOrderMutation,
  useUpdateOrderMutation,
  useDeleteOrderMutation,
  useOptinLinkMutation,
  useConvertLeadMutation,
  useListCampaignsQuery,
  usePreviewCampaignQuery,
  useCreateCampaignMutation,
  useSendCampaignMutation,
  useCancelCampaignMutation,
  useDeleteCampaignMutation,
} = crmApi;

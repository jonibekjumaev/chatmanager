import { baseApi } from '@/store/baseApi';
import type { KnowledgeItem, KnowledgeList } from '@/lib/types';

export const knowledgeApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    listKnowledge: build.query<KnowledgeList, void>({
      query: () => ({ url: '/knowledge' }),
      providesTags: ['Knowledge'],
    }),
    createKnowledge: build.mutation<KnowledgeItem, { title: string; content: string }>({
      query: (body) => ({ url: '/knowledge', method: 'POST', body }),
      invalidatesTags: ['Knowledge'],
    }),
    updateKnowledge: build.mutation<KnowledgeItem, { id: string; title: string; content: string }>({
      query: ({ id, ...body }) => ({ url: `/knowledge/${id}`, method: 'PUT', body }),
      invalidatesTags: ['Knowledge'],
    }),
    deleteKnowledge: build.mutation<null, string>({
      query: (id) => ({ url: `/knowledge/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Knowledge'],
    }),
  }),
});
export const {
  useListKnowledgeQuery,
  useCreateKnowledgeMutation,
  useUpdateKnowledgeMutation,
  useDeleteKnowledgeMutation,
} = knowledgeApi;

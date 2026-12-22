import { baseApi } from '@/store/baseApi';
import type { ImportField, ImportPreview, ImportResult, Page, Product, ProductInput } from '@/lib/types';

export interface ProductFilter {
  search?: string;
  available?: boolean;
}

export const productsApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    listProducts: build.infiniteQuery<Page<Product>, ProductFilter, string>({
      infiniteQueryOptions: { initialPageParam: '', getNextPageParam: (last) => last.nextCursor ?? undefined },
      query: ({ queryArg, pageParam }) => {
        const p = new URLSearchParams({ limit: '30' });
        if (queryArg.search) p.set('search', queryArg.search);
        if (queryArg.available !== undefined) p.set('available', String(queryArg.available));
        if (pageParam) p.set('cursor', pageParam);
        return { url: `/products?${p}` };
      },
      providesTags: ['Products'],
    }),
    createProduct: build.mutation<Product, ProductInput>({
      query: (body) => ({ url: '/products', method: 'POST', body }),
      invalidatesTags: ['Products'],
    }),
    updateProduct: build.mutation<Product, { id: string; patch: Partial<ProductInput> }>({
      query: ({ id, patch }) => ({ url: `/products/${id}`, method: 'PATCH', body: patch }),
      invalidatesTags: ['Products'],
    }),
    deleteProduct: build.mutation<null, string>({
      query: (id) => ({ url: `/products/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Products'],
    }),
    reindexProducts: build.mutation<{ queued: boolean }, void>({
      query: () => ({ url: '/products/reindex', method: 'POST' }),
    }),
    // ---- Excel / CSV import: nothing reaches the catalog until commit ----
    uploadImport: build.mutation<ImportPreview, File>({
      query: (file) => {
        const form = new FormData();
        form.append('file', file);
        return { url: '/products/import', form };
      },
    }),
    setImportMapping: build.mutation<ImportPreview, { id: string; mapping: Record<ImportField, number | null> }>({
      query: ({ id, mapping }) => ({ url: `/products/import/${id}/mapping`, method: 'PUT', body: { mapping } }),
    }),
    commitImport: build.mutation<ImportResult, { id: string; skipInvalid: boolean; missing: 'keep' | 'unavailable' }>({
      query: ({ id, ...body }) => ({ url: `/products/import/${id}/commit`, method: 'POST', body }),
      invalidatesTags: ['Products'],
    }),
  }),
});
export const {
  useListProductsInfiniteQuery,
  useCreateProductMutation,
  useUpdateProductMutation,
  useDeleteProductMutation,
  useReindexProductsMutation,
  useUploadImportMutation,
  useSetImportMappingMutation,
  useCommitImportMutation,
} = productsApi;

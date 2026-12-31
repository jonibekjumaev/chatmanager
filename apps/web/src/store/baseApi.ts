import { createApi, type BaseQueryFn } from '@reduxjs/toolkit/query/react';
import { ApiError } from '@/lib/api';
import type { ThunkExtra } from './types';

export interface QueryArg {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** multipart upload */
  form?: FormData;
}
export interface QueryError {
  status: number;
  message: string;
}

/** Routes every RTK Query request through the same ApiClient as the thunks (token, 401 handling, tests). */
export const apiBaseQuery: BaseQueryFn<QueryArg, unknown, QueryError> = async (arg, { extra }) => {
  const { api } = extra as ThunkExtra;
  try {
    const data = arg.form
      ? await api.upload(arg.url, arg.form)
      : arg.method === 'POST'
        ? await api.post(arg.url, arg.body)
        : arg.method === 'PUT'
          ? await api.put(arg.url, arg.body)
          : arg.method === 'PATCH'
            ? await api.patch(arg.url, arg.body)
            : arg.method === 'DELETE'
              ? await api.delete(arg.url)
              : await api.get(arg.url);
    return { data };
  } catch (e) {
    if (e instanceof ApiError) return { error: { status: e.status, message: e.message } };
    return { error: { status: 0, message: e instanceof Error ? e.message : 'Xatolik' } };
  }
};

export const baseApi = createApi({
  reducerPath: 'rq',
  baseQuery: apiBaseQuery,
  tagTypes: ['Leads', 'Products', 'AgentConfig', 'Notify', 'Knowledge', 'Customers', 'Campaigns', 'Team', 'Onboarding', 'Dashboard'],
  endpoints: () => ({}),
});

/** Readable message from an RTK Query error (a plain {status, message}). */
export const errorText = (e: unknown): string => (e as Partial<QueryError> | undefined)?.message || 'Xatolik';

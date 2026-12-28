import type { ApiClient } from '@/lib/api';

/** Injected into every thunk, so tests can pass a fake API. */
export interface ThunkExtra {
  api: ApiClient;
}

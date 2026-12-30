import { createAsyncThunk } from '@reduxjs/toolkit';
import type { ThunkExtra } from '@/store/types';

/** One-off API calls from the signed-out pages (sign-up, forgot password, invite). Use with `.unwrap()`. */
export const apiPost = createAsyncThunk<unknown, { path: string; body?: unknown }, { extra: ThunkExtra }>(
  'auth/apiPost',
  async ({ path, body }, { extra }) => extra.api.post(path, body),
);
export const apiGet = createAsyncThunk<unknown, { path: string }, { extra: ThunkExtra }>(
  'auth/apiGet',
  async ({ path }, { extra }) => extra.api.get(path),
);

/** Readable text of whatever `.unwrap()` threw (a serialized error: `{message}`). */
export const errMessage = (e: unknown): string => (e as { message?: string } | null)?.message || 'Xatolik';

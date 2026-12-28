import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { loggedOut } from '@/features/auth/authSlice';

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
}
let nextId = 1;

const slice = createSlice({
  name: 'ui',
  initialState: { toasts: [] as Toast[] },
  reducers: {
    toast: {
      reducer(state, a: PayloadAction<Toast>) {
        // Keep the screen calm: the 4 newest only.
        state.toasts = [...state.toasts, a.payload].slice(-4);
      },
      prepare: (text: string, kind: Toast['kind'] = 'info') => ({ payload: { id: nextId++, kind, text } }),
    },
    dismiss(state, a: PayloadAction<number>) {
      state.toasts = state.toasts.filter((t) => t.id !== a.payload);
    },
  },
  extraReducers: (b) => {
    b.addCase(loggedOut, (s) => {
      s.toasts = [];
    });
  },
});
export const uiActions = slice.actions;
export const uiReducer = slice.reducer;

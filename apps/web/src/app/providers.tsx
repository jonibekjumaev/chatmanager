'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Provider } from 'react-redux';
import { hydrate, loadSession, persistSession } from '@/features/auth/authSlice';
import { I18nProvider } from '@/i18n';
import { makeStore, type AppStore } from '@/store';

export function Providers({ children }: { children: ReactNode }) {
  const [store] = useState<AppStore>(() => makeStore());
  useEffect(() => {
    // localStorage only exists in the browser, so the saved session is read after mount.
    store.dispatch(hydrate(loadSession()));
    return persistSession(store);
  }, [store]);
  return (
    <Provider store={store}>
      <I18nProvider>{children}</I18nProvider>
    </Provider>
  );
}

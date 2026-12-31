import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';
import { ru } from '@/i18n/ru';
import { I18nProvider, LANG_KEY, LanguageSwitch, translate } from '@/i18n';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { hydrate } from '@/features/auth/authSlice';
import { DashboardPage } from '@/features/analytics/DashboardPage';
import { fakeApi, renderWithStore } from './helpers';
import { makeStore } from '@/store';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/login' }));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'i18n' ? [] : sources(p);
    return /\.tsx?$/.test(n) ? [p] : [];
  });
}

describe('translations', () => {
  it('every t(\'...\') text in the code has a Russian translation', () => {
    const missing: string[] = [];
    for (const f of sources('src')) {
      for (const m of [...readFileSync(f, 'utf8').matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)]) {
        const key = (m[1] ?? '').replace(/\\'/g, "'");
        if (!ru[key]) missing.push(`${f}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('labels chosen at run time (menu, statuses, modes, setup titles) are translated too', () => {
    const dynamic = [
      'Sozlash', 'Boshqaruv', 'Suhbatlar', 'Buyurtmalar', 'Mijozlar', 'Kampaniyalar', 'Mahsulotlar', 'Talab', 'Bilim bazasi', 'AI sozlamalari', 'Jamoa',
      'Yangi', 'Bog‘lanildi', 'Sotildi', 'Rad etildi', 'Hammasi', 'AI', 'Operator', 'Pauza', 'Siz', 'Ega',
      'Bugun', '7 kun', '30 kun', '90 kun', 'Sinov', 'Asosiy',
      'AI mijozlarga o‘zi javob beradi.', 'Faqat siz javob berasiz, AI jim.', 'AI ham, avtomatik javob ham o‘chiq.',
      'Telefon raqami to‘g‘ri emas. Masalan: 90 123 45 67', 'Telefon raqamingizni Telegram orqali tasdiqlaymiz.',
      'Ro‘yxatdan o‘tgan telefon raqamingizni yozing. Kodni Telegram bot yuboradi.', 'Summani raqam bilan kiriting, masalan 250000',
      'Parol kamida 8 ta belgidan iborat bo‘lsin', 'Telefon yoki parol noto‘g‘ri', 'Kirib bo‘lmadi', 'Vaqt tugadi. Qaytadan kiring.', 'Xatolik', 'Havola yaroqsiz',
      '1. Telegram’ingizni ulang', '2. Telegram Business’ni ulang', '3. Mahsulotlarni yuklang', '4. AI’ga qisqa ko‘rsatma bering',
    ];
    expect(dynamic.filter((k) => !ru[k])).toEqual([]);
  });

  it('a translation keeps every {placeholder} of its key', () => {
    const bad = Object.entries(ru).filter(([k, v]) => {
      const a = (k.match(/\{\w+\}/g) ?? []).sort().join();
      const b = (v.match(/\{\w+\}/g) ?? []).sort().join();
      return a !== b;
    });
    expect(bad).toEqual([]);
  });

  it('Uzbek is the key, Russian comes from the table, unknown text passes through, placeholders are filled', () => {
    expect(translate('uz', 'Kirish')).toBe('Kirish');
    expect(translate('ru', 'Kirish')).toBe('Войти');
    expect(translate('ru', 'Unknown server error')).toBe('Unknown server error');
    expect(translate('ru', 'Sinov: {n} kun qoldi', { n: 3 })).toBe('Пробный период: осталось дней: 3');
    expect(translate('uz', 'Sinov: {n} kun qoldi', { n: 3 })).toBe('Sinov: 3 kun qoldi');
  });
});

describe('language switch', () => {
  beforeEach(() => window.localStorage.removeItem(LANG_KEY));

  function renderLogin() {
    return render(
      <Provider store={makeStore({ api: fakeApi({}).api })}>
        <I18nProvider>
          <LoginPage />
        </I18nProvider>
      </Provider>,
    );
  }

  it('starts in Uzbek, switches to Russian, remembers it and sets <html lang>', async () => {
    const view = renderLogin();
    expect(screen.getByRole('button', { name: 'Kirish' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Рус' }));
    expect(await screen.findByRole('button', { name: 'Войти' })).toBeInTheDocument();
    expect(screen.getByText('Номер телефона')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('ru');
    expect(window.localStorage.getItem(LANG_KEY)).toBe('ru');
    view.unmount();
    // a new visit starts in the saved language
    renderLogin();
    expect(await screen.findByRole('button', { name: 'Войти' })).toBeInTheDocument();
  });

  it('switches back to Uzbek', async () => {
    window.localStorage.setItem(LANG_KEY, 'ru');
    renderLogin();
    await userEvent.click(await screen.findByRole('button', { name: 'O‘z' }));
    expect(await screen.findByRole('button', { name: 'Kirish' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('uz');
  });

  it('translates a data page and formats money for the language', async () => {
    const owner = (s: any) => s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
    const { api } = fakeApi({
      'GET /subscription': () => ({ plan: 'basic', state: 'paid', active: true, endsAt: '2027-01-01T00:00:00.000Z', daysLeft: 12, tokens: { month: '2026-01', used: 0, limit: 1000 } }),
      'GET /analytics/summary?days=7': () => ({
        days: 7, since: '', leads: { count: 1, previous: 0 }, conversations: { count: 1, previous: 1 },
        aiResolved: { count: 1, of: 2, percent: 50 }, afterHours: { configured: false, messages: 0, conversations: 0, hours: null },
        orders: { count: 1, previous: 0, revenue: 350000, leadConversionPercent: 100 },
        leadRate: { ai: { chats: 1, leads: 1, percent: 100 }, human: { chats: 0, leads: 0, percent: null } },
        byDay: [], topProducts: [], missing: [], soldOut: [], newLeads: [], recent: [],
      }),
    });
    window.localStorage.setItem(LANG_KEY, 'ru');
    renderWithStore(
      <I18nProvider>
        <DashboardPage />
        <LanguageSwitch />
      </I18nProvider>,
      api,
      owner,
    );
    expect((await screen.findAllByText('Новые лиды')).length).toBeGreaterThan(0);
    expect(screen.getByText('Тариф «Базовый»: осталось дней: 12', { exact: false })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/350\s?000 сум/)).toBeInTheDocument());
  });
});

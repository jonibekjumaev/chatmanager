import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { SetupPage } from '@/features/onboarding/SetupPage';
import { fakeApi, renderWithStore } from './helpers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/setup' }));

const owner = (s: any) => s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role: 'owner' }, expiresAt: Date.now() + 1e6 }));
const state = (done: boolean[], over = {}) => ({
  dismissed: false,
  complete: done.every(Boolean),
  botUsername: 'testbot',
  steps: [
    { key: 'owner_telegram', done: done[0] },
    { key: 'business', done: done[1] },
    { key: 'catalog', done: done[2] },
    { key: 'agent', done: done[3] },
  ],
  ...over,
});
const cfg = { businessName: 'Termiz Tort', tone: null, languages: ['uz', 'ru'], rules: [], handoffConditions: [], workingHours: '9-18', script: 'x', forbidden: ['a'], autoReturnMinutes: 30, version: 1 };

describe('setup checklist', () => {
  it('opens the first unfinished step and shows progress', async () => {
    const { api } = fakeApi({
      'GET /onboarding': () => state([true, false, false, false]),
      'GET /notify-settings': () => ({ channel: 'telegram', phone: null, telegramConnected: true, botConfigured: true, canLink: true }),
    });
    renderWithStore(<SetupPage />, api, owner);
    expect(await screen.findByText('1 / 4 bajarildi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2\. Telegram Business/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /1\. Telegram’ingizni ulang/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('step 1: gets the Telegram link for the owner', async () => {
    const { api, calls } = fakeApi({
      'GET /onboarding': () => state([false, false, false, false]),
      'GET /notify-settings': () => ({ channel: 'telegram', phone: null, telegramConnected: false, botConfigured: true, canLink: true }),
      'POST /notify-settings/telegram-link': () => ({ url: 'https://t.me/testbot?start=abc', expiresInSeconds: 900 }),
    });
    renderWithStore(<SetupPage />, api, owner);
    await userEvent.click(await screen.findByRole('button', { name: 'Ulash havolasini olish' }));
    expect(await screen.findByRole('link', { name: 'Telegram’da ochish' })).toHaveAttribute('href', 'https://t.me/testbot?start=abc');
    expect(calls.some((c) => c.path === '/notify-settings/telegram-link')).toBe(true);
  });

  it('step 2 names the bot and tells the steps; it waits for step 1', async () => {
    const ready = fakeApi({ 'GET /onboarding': () => state([true, false, false, false]), 'GET /notify-settings': () => ({}) });
    const { unmount } = renderWithStore(<SetupPage />, ready.api, owner);
    const body = (await screen.findByText(/Chatbotlar/)).closest('li')!;
    expect(body).toBeTruthy();
    expect(screen.getByText('@testbot')).toBeInTheDocument();
    expect(screen.getByText(/Xabarlarga javob berish/)).toBeInTheDocument();
    unmount();

    const notYet = fakeApi({ 'GET /onboarding': () => state([false, false, false, false]), 'GET /notify-settings': () => ({}) });
    renderWithStore(<SetupPage />, notYet.api, owner);
    await userEvent.click(await screen.findByRole('button', { name: /2\. Telegram Business/ }));
    expect(await screen.findByText(/Avval 1-qadamni bajaring/)).toBeInTheDocument();
    expect(screen.queryByText(/Chatbotlar/)).toBeNull();
  });

  it('a finished step shows as done and the whole list says everything is ready', async () => {
    const { api } = fakeApi({ 'GET /onboarding': () => state([true, true, true, true]), 'GET /notify-settings': () => ({}) });
    renderWithStore(<SetupPage />, api, owner);
    expect(await screen.findByText(/Hammasi tayyor/)).toBeInTheDocument();
    expect(screen.getAllByText('· tayyor')).toHaveLength(4);
  });

  it('step 4 saves the tone and rules and keeps every other setting', async () => {
    const { api, calls } = fakeApi({
      'GET /onboarding': () => state([true, true, true, false]),
      'GET /agent-config': () => cfg,
      'PUT /agent-config': (_p, body) => ({ ...(body as object), version: 2 }),
    });
    renderWithStore(<SetupPage />, api, owner);
    await userEvent.type(await screen.findByLabelText('Muloqot uslubi'), 'samimiy');
    await userEvent.type(screen.getByLabelText(/Qoidalar/), 'Faqat Termiz bo‘ylab{enter}  Oldindan buyurtma ');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByText('Saqlandi ✅')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      businessName: 'Termiz Tort',
      tone: 'samimiy',
      languages: ['ru', 'uz'],
      rules: ['Faqat Termiz bo‘ylab', 'Oldindan buyurtma'],
      handoffConditions: [],
      workingHours: '9-18',
      script: 'x',
      forbidden: ['a'],
      autoReturnMinutes: 30,
    });
  });

  it('step 3 opens the existing import wizard', async () => {
    const { api } = fakeApi({ 'GET /onboarding': () => state([true, true, false, false]) });
    renderWithStore(<SetupPage />, api, owner);
    await userEvent.click(await screen.findByRole('button', { name: 'Fayl yuklash' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('"later" hides the reminder and can be undone', async () => {
    let dismissed = false;
    const { api, calls } = fakeApi({
      'GET /onboarding': () => state([false, false, false, false], { dismissed }),
      'GET /notify-settings': () => ({}),
      'POST /onboarding/dismiss': () => ((dismissed = true), state([false, false, false, false], { dismissed })),
      'DELETE /onboarding/dismiss': () => ((dismissed = false), state([false, false, false, false], { dismissed })),
    });
    renderWithStore(<SetupPage />, api, owner);
    await userEvent.click(await screen.findByRole('button', { name: 'Keyinroq sozlayman' }));
    expect(await screen.findByRole('button', { name: 'Eslatma kartasini qaytarish' })).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/onboarding/dismiss')).toBe(true);
  });
});

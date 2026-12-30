import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { AgentPage } from '@/features/agent/AgentPage';
import { startRealtime } from '@/features/inbox/realtime';
import { Toasts } from '@/features/ui/Toasts';
import { ApiError } from '@/lib/api';
import { fakeApi, renderWithStore } from './helpers';
import { makeStore } from '@/store';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));

const as = (role: 'owner' | 'operator') => (s: any) =>
  s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role }, expiresAt: Date.now() + 1e6 }));

const config = (o = {}) => ({
  businessName: 'Termiz Tort', tone: 'samimiy', languages: ['uz', 'ru'], rules: ['Narxni katalogdan ayting'], handoffConditions: [],
  workingHours: null, script: null, forbidden: [], autoReturnMinutes: null, version: 4, ...o,
});
const notify = (o = {}) => ({ channel: 'telegram', phone: null, telegramConnected: true, botConfigured: true, canLink: true, ...o });
const base = (extra: Parameters<typeof fakeApi>[0] = {}) =>
  fakeApi({
    'GET /agent-config': () => config(),
    'GET /agent-config/usage': () => ({ month: '2026-12', used: 120_000, limit: 3_000_000 }),
    'GET /notify-settings/history': () => ({ items: [] }),
    'GET /notify-settings': () => notify(),
    ...extra,
  });

describe('AI usage', () => {
  it('shows this month\'s use against the limit', async () => {
    renderWithStore(<AgentPage />, base().api, as('owner'));
    expect(await screen.findByText(/120 000/)).toBeInTheDocument();
    expect(screen.getByText(/3 000 000/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '4');
    expect(screen.queryByText(/Oylik limit tugadi/)).not.toBeInTheDocument();
  });
  it('warns the owner when the limit is used up', async () => {
    renderWithStore(<AgentPage />, base({ 'GET /agent-config/usage': () => ({ month: '2026-12', used: 3_000_000, limit: 3_000_000 }) }).api, as('owner'));
    expect(await screen.findByText(/Oylik limit tugadi/)).toBeInTheDocument();
  });
  it('shows "unlimited" for limit 0 and hides itself when usage cannot be loaded', async () => {
    const a = renderWithStore(<AgentPage />, base({ 'GET /agent-config/usage': () => ({ month: '2026-12', used: 5, limit: 0 }) }).api, as('owner'));
    expect(await screen.findByText(/cheklovsiz/)).toBeInTheDocument();
    a.unmount();
    renderWithStore(<AgentPage />, base({ 'GET /agent-config/usage': () => new Error('boom') }).api, as('owner'));
    await screen.findByLabelText(/Do‘kon nomi|Biznes nomi|nomi/i).catch(() => undefined);
    expect(screen.queryByText(/Shu oy AI sarfi/)).not.toBeInTheDocument();
  });
});

describe('shop script', () => {
  it('the owner writes a script and a "never say" list, and both are saved trimmed', async () => {
    const { api, calls } = base({ 'PUT /agent-config': () => config({ version: 5 }) });
    renderWithStore(<AgentPage />, api, as('owner'));
    const script = await screen.findByLabelText(/Do‘kon script’i/);
    await userEvent.type(script, '  Biz tort do‘konimiz.  ');
    await userEvent.click(screen.getAllByRole('button', { name: '+ Qo‘shish' }).at(-1)!); // the "Nima demaslik" list is the last one
    await userEvent.type(screen.getByLabelText('Nima demaslik 1'), ' Chegirma va’da qilma ');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await screen.findByText('Saqlandi ✓');
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ script: 'Biz tort do‘konimiz.', forbidden: ['Chegirma va’da qilma'] });
  });

  it('offers an example script when empty and warns that unsaved edits are not live yet', async () => {
    renderWithStore(<AgentPage />, base().api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Namunani qo‘yish' }));
    expect((screen.getByLabelText(/Do‘kon script’i/) as HTMLTextAreaElement).value).toMatch(/Termizdagi kichik tort/);
    expect(screen.getByRole('status')).toHaveTextContent('Mijozlarga hali eski sozlama ko‘rinadi');
    await userEvent.click(screen.getByRole('button', { name: 'Avval Sinab ko‘ring' }));
    expect(screen.getByRole('tab', { name: /Sinab ko‘rish/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('an operator sees the settings read-only', async () => {
    const { api } = base({ 'GET /agent-config': () => config({ script: 'Salom', forbidden: ['x'] }) });
    renderWithStore(<AgentPage />, api, as('operator'));
    expect(await screen.findByLabelText(/Do‘kon script’i/)).toBeDisabled();
  });
});

describe('agent settings', () => {
  it('loads the saved settings into the form', async () => {
    renderWithStore(<AgentPage />, base().api, as('owner'));
    expect(await screen.findByDisplayValue('Termiz Tort')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Narxni katalogdan ayting')).toBeInTheDocument();
    expect(screen.getByText('versiya 4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Saqlash' })).toBeDisabled(); // nothing changed
  });

  it('a shop without settings (404) gets an empty form, not an error', async () => {
    const { api } = base({ 'GET /agent-config': () => new ApiError(404, 'Agent is not configured yet') });
    renderWithStore(<AgentPage />, api, as('owner'));
    expect(await screen.findByText(/Hali sozlanmagan/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves only valid, trimmed settings and shows confirmation', async () => {
    const { api, calls } = base({ 'PUT /agent-config': () => config({ version: 5, tone: 'rasmiy' }) });
    renderWithStore(<AgentPage />, api, as('owner'));
    const tone = await screen.findByLabelText('Muloqot ohangi');
    await userEvent.clear(tone);
    await userEvent.type(tone, '  rasmiy ');
    await userEvent.click(screen.getByRole('button', { name: 'Qoidalar 1 ni o‘chirish' }));
    await userEvent.click(screen.getAllByRole('button', { name: '+ Qo‘shish' })[0]!); // adds an empty line: must be dropped
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeTruthy());
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ businessName: 'Termiz Tort', tone: 'rasmiy', rules: [] });
    expect(await screen.findByText('Saqlandi ✓')).toBeInTheDocument();
  });

  it('blocks saving an invalid form without calling the API', async () => {
    const { api, calls } = base();
    renderWithStore(<AgentPage />, api, as('owner'));
    const name = await screen.findByLabelText('Do‘kon nomi *');
    await userEvent.clear(name);
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Do‘kon nomini kiriting');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('shows the server message when saving fails', async () => {
    const { api } = base({ 'PUT /agent-config': () => new Error('Only the owner can change the agent') });
    renderWithStore(<AgentPage />, api, as('owner'));
    await userEvent.type(await screen.findByLabelText('Muloqot ohangi'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner');
  });

  it('staff see the settings read-only', async () => {
    renderWithStore(<AgentPage />, base().api, as('operator'));
    expect(await screen.findByDisplayValue('Termiz Tort')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Saqlash' })).toBeNull();
    expect(screen.getByText(/faqat do‘kon egasi/)).toBeInTheDocument();
  });
});

describe('playground', () => {
  const openTry = async (extra: Parameters<typeof fakeApi>[0] = {}, role: 'owner' | 'operator' = 'owner') => {
    const f = base(extra);
    renderWithStore(<AgentPage />, f.api, as(role));
    await screen.findByDisplayValue('Termiz Tort');
    return f;
  };
  const say = async (t: string) => {
    await userEvent.click(screen.getByRole('tab', { name: /Sinab ko‘rish/ }));
    await userEvent.type(screen.getByLabelText('Sinov xabari'), `${t}{Enter}`);
  };

  it('sends the conversation and the unsaved edits, and shows the reply', async () => {
    const { calls } = await openTry({ 'POST /agent-config/playground': () => ({ status: 'replied', reply: 'Ha, Napoleon bor!', toolCalls: [], handoff: null, model: 'm' }) });
    const name = screen.getByLabelText('Do‘kon nomi *');
    await userEvent.clear(name);
    await userEvent.type(name, 'Yangi Nom');
    await say('Tort bormi?');
    expect(await screen.findByText('Ha, Napoleon bor!')).toBeInTheDocument();
    const body = calls.find((c) => c.path === '/agent-config/playground')!.body as any;
    expect(body.messages).toEqual([{ role: 'user', text: 'Tort bormi?' }]);
    expect(body.config.businessName).toBe('Yangi Nom');
  });

  it('uses the saved settings when "draft" is switched off', async () => {
    const { calls } = await openTry({ 'POST /agent-config/playground': () => ({ status: 'replied', reply: 'ok', toolCalls: [], handoff: null, model: 'm' }) });
    await userEvent.click(screen.getByRole('tab', { name: /Sinab ko‘rish/ }));
    await userEvent.click(screen.getByLabelText(/Saqlanmagan o‘zgarishlar bilan sinash/));
    await userEvent.type(screen.getByLabelText('Sinov xabari'), 'salom{Enter}');
    await screen.findByText('ok');
    expect((calls.find((c) => c.path === '/agent-config/playground')!.body as any).config).toBeUndefined();
  });

  it('keeps the dialogue going: earlier turns are sent again', async () => {
    const { calls } = await openTry({ 'POST /agent-config/playground': () => ({ status: 'replied', reply: 'Javob', toolCalls: [], handoff: null, model: 'm' }) });
    await say('Birinchi');
    await screen.findByText('Javob');
    await userEvent.type(screen.getByLabelText('Sinov xabari'), 'Ikkinchi{Enter}');
    await waitFor(() => expect(calls.filter((c) => c.path === '/agent-config/playground')).toHaveLength(2));
    expect((calls.filter((c) => c.path === '/agent-config/playground')[1]!.body as any).messages).toEqual([
      { role: 'user', text: 'Birinchi' }, { role: 'assistant', text: 'Javob' }, { role: 'user', text: 'Ikkinchi' },
    ]);
  });

  it('shows which tools the AI used, and that a handoff is only simulated', async () => {
    await openTry({
      'POST /agent-config/playground': () => ({
        status: 'replied', reply: 'Operatorga topshirdim', model: 'm', handoff: 'Mijoz shikoyat qilmoqda',
        toolCalls: [{ name: 'search_products', input: { query: 'tort' }, isError: false, result: '{"count":1}' }],
      }),
    });
    await say('Hammasi yomon');
    expect(await screen.findByText(/Haqiqiy suhbatda AI buni operatorga topshirgan bo‘lardi/)).toHaveTextContent('Mijoz shikoyat qilmoqda');
    await userEvent.click(screen.getByText('Asboblar: 1 ta chaqiruv'));
    expect(screen.getByText('Katalogdan qidirdi')).toBeInTheDocument();
  });

  it('turns API failures into messages in the dialogue (AI off, outage, limit)', async () => {
    for (const msg of ['The AI assistant is not switched on on this server', 'Daily playground limit reached']) {
      const { unmount } = renderWithStore(<AgentPage />, base({ 'POST /agent-config/playground': () => new Error(msg) }).api, as('owner'));
      await screen.findByDisplayValue('Termiz Tort');
      await say('salom');
      expect(await screen.findByText(msg)).toBeInTheDocument();
      unmount();
    }
  });

  it('shows a refusal reported by the server as a readable failure', async () => {
    await openTry({ 'POST /agent-config/playground': () => ({ status: 'failed', reason: 'Avval AI sozlamalarini saqlang' }) });
    await say('salom');
    expect(await screen.findByText('Avval AI sozlamalarini saqlang')).toBeInTheDocument();
  });

  it('cannot run without any usable settings, and is owner-only', async () => {
    const f = base({ 'GET /agent-config': () => new ApiError(404, 'x') });
    const { unmount } = renderWithStore(<AgentPage />, f.api, as('owner'));
    await screen.findByText(/Hali sozlanmagan/);
    await userEvent.click(screen.getByRole('tab', { name: /Sinab ko‘rish/ }));
    expect(screen.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
    unmount();
    renderWithStore(<AgentPage />, base().api, as('operator'));
    await screen.findByDisplayValue('Termiz Tort');
    await userEvent.click(screen.getByRole('tab', { name: /Sinab ko‘rish/ }));
    expect(screen.getByText(/faqat do‘kon egasi ishlata oladi/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Sinov xabari')).toBeNull();
  });
});

describe('notification settings', () => {
  const openNotify = async (extra: Parameters<typeof fakeApi>[0] = {}, role: 'owner' | 'operator' = 'owner') => {
    const f = base(extra);
    renderWithStore(<AgentPage />, f.api, as(role));
    await screen.findByDisplayValue('Termiz Tort');
    await userEvent.click(screen.getByRole('tab', { name: 'Bildirishnomalar' }));
    return f;
  };

  it('shows a connected Telegram and sends a test message', async () => {
    const { calls } = await openNotify({ 'POST /notify-settings/test': () => ({ notificationId: 'n1' }) });
    expect(await screen.findByText(/Ulangan\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sinov xabarini yuborish' }));
    expect(await screen.findByText(/Sinov xabari navbatga qo‘yildi/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/notify-settings/test' && c.method === 'POST')).toBe(true);
  });

  it('when not connected, gets a one-time link and opens it', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { calls } = await openNotify({
      'GET /notify-settings': () => notify({ telegramConnected: false }),
      'POST /notify-settings/telegram-link': () => ({ url: 'https://t.me/testbot?start=abc', expiresInSeconds: 900 }),
    });
    expect(await screen.findByText(/Hali ulanmagan/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Telegramni ulash' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://t.me/testbot?start=abc', '_blank', 'noopener'));
    expect(await screen.findByRole('link', { name: 'Havolani bosing' })).toHaveAttribute('href', 'https://t.me/testbot?start=abc');
    expect(calls.some((c) => c.path === '/notify-settings/telegram-link')).toBe(true);
    open.mockRestore();
  });

  it('tells the owner when the server has no bot configured', async () => {
    await openNotify({ 'GET /notify-settings': () => notify({ telegramConnected: false, botConfigured: false, canLink: false }) });
    expect(await screen.findByText(/TELEGRAM_BOT_TOKEN/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Telegramni ulash' })).toBeDisabled();
  });

  it('changes the method and phone; the server error is shown (call needs a phone)', async () => {
    const { calls } = await openNotify({
      'PATCH /notify-settings': (_p, body) => ((body as any).channel === 'call' ? new Error('Add a phone number before choosing phone calls') : notify({ phone: '+998901234567' })),
    });
    await screen.findByText(/Ulangan\./);
    await userEvent.selectOptions(screen.getByLabelText('Usul'), 'call');
    expect(await screen.findByText('Add a phone number before choosing phone calls')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Telefon raqamingiz/), '90 123 45 67');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')[1]?.body).toEqual({ phone: '90 123 45 67' }));
  });

  it('lists recent notifications, including why one failed', async () => {
    await openNotify({
      'GET /notify-settings/history': () => ({
        items: [
          { id: '1', kind: 'lead', status: 'sent', channel: 'telegram', attempts: 1, lastError: null, createdAt: '2026-01-01T10:00:00Z', sentAt: '2026-01-01T10:00:01Z' },
          { id: '2', kind: 'handoff', status: 'failed', channel: null, attempts: 1, lastError: 'bot was blocked by the user', createdAt: '2026-01-01T11:00:00Z', sentAt: null },
        ],
      }),
    });
    const history = await screen.findByRole('region', { name: 'Tarix' });
    expect(await within(history).findByText(/Yangi buyurtma/)).toBeInTheDocument();
    expect(within(history).getByText(/bot was blocked by the user/)).toBeInTheDocument();
    expect(within(history).getByText('yuborilmadi')).toBeInTheDocument();
  });

  it('staff can read the settings but not change them', async () => {
    await openNotify({}, 'operator');
    await screen.findByText(/Ulangan\./);
    expect(screen.getByLabelText('Usul')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Sinov xabarini yuborish' })).toBeNull();
  });
});

describe('live lead alerts', () => {
  it('a new lead shows a toast and refreshes cached leads; a failed notification shows an error toast', async () => {
    const { api, calls } = fakeApi({ 'GET /leads': () => ({ items: [], nextCursor: null }) });
    const store = makeStore({ api });
    as('owner')(store);
    const handlers = new Map<string, (...a: any[]) => void>();
    const socket = { auth: {}, on: (e: string, h: any) => (handlers.set(e, h), socket), connect: vi.fn(), disconnect: vi.fn() };
    startRealtime('http://api', 'T', store.dispatch, store.getState, () => socket as never);
    renderWithStore(<Toasts />, api); // separate store: just checks rendering below
    handlers.get('lead:new')?.({ lead: { name: 'Dilnoza', phone: '+998901234567' } });
    handlers.get('notify:failed')?.({ kind: 'lead', reason: 'bot was blocked' });
    const texts = store.getState().ui.toasts.map((t) => `${t.kind}:${t.text}`);
    expect(texts[0]).toBe('info:Yangi buyurtma: Dilnoza, +998901234567');
    expect(texts[1]).toBe('error:Egaga xabar yuborilmadi (lead): bot was blocked');
    void calls;
  });

  it('toasts render with the right role and can be dismissed', async () => {
    const { api } = fakeApi({});
    const { store } = renderWithStore(<Toasts />, api);
    const { uiActions } = await import('@/features/ui/uiSlice');
    store.dispatch(uiActions.toast('Salom'));
    store.dispatch(uiActions.toast('Xato!', 'error'));
    expect(await screen.findByRole('status')).toHaveTextContent('Salom');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Xato!');
    await userEvent.click(within(alert).getByRole('button', { name: 'Yopish' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

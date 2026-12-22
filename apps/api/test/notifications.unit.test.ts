import { describe, expect, it, vi } from 'vitest';
import { TelegramApiError, callTelegram } from '../src/channels/telegram-api';
import { escapeHtml, handoffMessage, leadMessage } from '../src/notifications/messages';
import { CallStubStrategy, StrategyUnavailableError, TelegramOwnerStrategy } from '../src/notifications/strategies';

const target = { tenantId: 't1', telegramChatId: '555', phone: null };
const jsonResponse = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('owner messages', () => {
  it('escapes customer-written text so it cannot inject markup', () => {
    expect(escapeHtml('<b>&</b>')).toBe('&lt;b&gt;&amp;&lt;/b&gt;');
    const text = leadMessage({
      name: '<b>Ali</b>',
      phone: '+998901234567',
      product: 'Tort <i>"Napoleon"</i>',
      note: 'a & b',
      channel: 'telegram',
      chatUrl: null,
    });
    expect(text).not.toContain('<b>Ali');
    expect(text).toContain('&lt;b&gt;Ali&lt;/b&gt;');
    expect(text).toContain('a &amp; b');
    expect(text).toContain('+998901234567');
  });

  it('only includes the chat link when there is one, and escapes it', () => {
    const base = { name: 'Ali', phone: '+998901234567', product: null, note: null, channel: 'telegram' };
    expect(leadMessage({ ...base, chatUrl: null })).not.toContain('<a ');
    expect(leadMessage({ ...base, chatUrl: 'https://x.uz/inbox/1?a=1&b="2"' })).toContain('a=1&amp;b=');
  });

  it('keeps very long customer text within Telegram limits', () => {
    const text = leadMessage({
      name: 'x'.repeat(5000),
      phone: '+998901234567',
      product: 'p'.repeat(5000),
      note: 'n'.repeat(5000),
      channel: 'telegram',
      chatUrl: null,
    });
    expect(text.length).toBeLessThan(4096);
    const h = handoffMessage({ customer: 'c'.repeat(9999), reason: 'r'.repeat(9999), lastMessage: 'm'.repeat(9999), channel: 'telegram', chatUrl: null });
    expect(h.length).toBeLessThan(4096);
  });

  it('handoff message names the reason and the last customer message', () => {
    const h = handoffMessage({ customer: 'Ali', reason: 'Narxni kelishmoqchi', lastMessage: 'Chegirma bormi?', channel: 'telegram', chatUrl: null });
    expect(h).toContain('Narxni kelishmoqchi');
    expect(h).toContain('Chegirma bormi?');
  });
});

describe('TelegramOwnerStrategy', () => {
  it('sends a plain bot message to the owner chat (no business connection)', async () => {
    const f = jsonResponse(200, { ok: true, result: { message_id: 1 } });
    await new TelegramOwnerStrategy('123:SECRET', f as never).send(target, 'salom');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bot123:SECRET/sendMessage');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ chat_id: 555, text: 'salom', parse_mode: 'HTML' });
    expect(body.business_connection_id).toBeUndefined();
  });

  it('is unavailable (not a crash) without a bot token or a connected chat', async () => {
    await expect(new TelegramOwnerStrategy(undefined).send(target, 'x')).rejects.toBeInstanceOf(StrategyUnavailableError);
    await expect(
      new TelegramOwnerStrategy('t').send({ ...target, telegramChatId: null }, 'x'),
    ).rejects.toThrow(/not connected/);
  });

  it('marks 4xx as permanent but 429 and 5xx as retryable, and never leaks the token', async () => {
    const blocked = new TelegramOwnerStrategy('123:SECRET', jsonResponse(403, { ok: false, description: 'bot was blocked' }) as never);
    const err = await blocked.send(target, 'x').catch((e) => e);
    expect(err).toBeInstanceOf(TelegramApiError);
    expect(err.permanent).toBe(true);
    expect(err.message).not.toContain('SECRET');

    const limited = await callTelegram('t', 'sendMessage', {}, jsonResponse(429, { ok: false, description: 'slow down', parameters: { retry_after: 7 } }) as never).catch((e) => e);
    expect(limited.permanent).toBe(false);
    expect(limited.retryAfterSeconds).toBe(7);

    const down = await callTelegram('t', 'sendMessage', {}, jsonResponse(502, { ok: false }) as never).catch((e) => e);
    expect(down.permanent).toBe(false);
  });
});

describe('CallStubStrategy', () => {
  it('never pretends to call: reports unavailable so the notifier falls back', async () => {
    await expect(new CallStubStrategy().send({ ...target, phone: '+998901234567' })).rejects.toBeInstanceOf(StrategyUnavailableError);
  });
});

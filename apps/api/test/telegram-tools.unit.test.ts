import { describe, expect, it } from 'vitest';
import { deleteWebhook, diagnose, REQUIRED_UPDATES, setWebhook } from '../src/channels/telegram/webhook-tools';

/** A fake Telegram: method -> result (or a failure). Records every call. */
function fakeTelegram(results: Record<string, unknown | Error>) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const method = url.split('/').pop()!;
    calls.push({ method, body: JSON.parse(init.body) });
    const r = results[method];
    if (r instanceof Error) return new Response(JSON.stringify({ ok: false, description: r.message }), { status: 401 });
    return new Response(JSON.stringify({ ok: true, result: r }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const env = { TELEGRAM_BOT_TOKEN: '123:SECRET', TELEGRAM_BOT_USERNAME: 'shop_bot', TELEGRAM_WEBHOOK_SECRET: 'secret-12345' };
const goodMe = { id: 1, username: 'shop_bot', can_connect_to_business: true };
const goodHook = { url: 'https://x.example/webhooks/telegram', allowed_updates: [...REQUIRED_UPDATES], pending_update_count: 0 };
const levels = (cs: { level: string }[]) => cs.map((c) => c.level);
const text = (cs: { text: string }[]) => cs.map((c) => c.text).join('\n');

describe('telegram:doctor', () => {
  it('everything right: only ok lines', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: goodMe, getWebhookInfo: goodHook });
    const cs = await diagnose(env, fetchImpl);
    expect(levels(cs).every((l) => l === 'ok')).toBe(true);
  });

  it('never prints the token', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: new Error('Unauthorized'), getWebhookInfo: goodHook });
    expect(text(await diagnose(env, fetchImpl))).not.toContain('SECRET');
  });

  it('a revoked or wrong token is explained', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: new Error('Unauthorized') });
    const cs = await diagnose(env, fetchImpl);
    expect(levels(cs)).toContain('fail');
    expect(text(cs)).toMatch(/revoke qilingan/);
  });

  it('no token / short secret / no username', async () => {
    expect(text(await diagnose({}, fakeTelegram({}).fetchImpl))).toMatch(/TELEGRAM_BOT_TOKEN yo‘q/);
    const cs = await diagnose({ TELEGRAM_BOT_TOKEN: 't' }, fakeTelegram({ getMe: goodMe, getWebhookInfo: goodHook }).fetchImpl);
    expect(text(cs)).toMatch(/TELEGRAM_WEBHOOK_SECRET yo‘q/);
    expect(text(cs)).toMatch(/TELEGRAM_BOT_USERNAME yo‘q/);
  });

  it('Business Mode off in BotFather is called out with the exact menu path', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: { ...goodMe, can_connect_to_business: false }, getWebhookInfo: goodHook });
    expect(text(await diagnose(env, fetchImpl))).toMatch(/Bot Settings → Business Mode/);
  });

  it('a username that does not belong to the token is a failure', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: { ...goodMe, username: 'other_bot' }, getWebhookInfo: goodHook });
    expect(text(await diagnose(env, fetchImpl))).toMatch(/mos emas/);
  });

  it('webhook missing, plain http, wrong path, missing update types', async () => {
    expect(text(await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { url: '' } }).fetchImpl))).toMatch(/Webhook o‘rnatilmagan/);
    expect(text(await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { ...goodHook, url: 'http://x/webhooks/telegram' } }).fetchImpl))).toMatch(/https emas/);
    expect(text(await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { ...goodHook, url: 'https://x/hook' } }).fetchImpl))).toMatch(/bilan tugamaydi/);
    const cs = await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { ...goodHook, allowed_updates: ['message'] } }).fetchImpl);
    expect(text(cs)).toMatch(/yo‘q: business_message, business_connection/);
  });

  it('a recent webhook error is a failure, an old one only a warning; queued updates warn', async () => {
    const now = Date.now();
    const recent = await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { ...goodHook, last_error_date: Math.floor(now / 1000) - 120, last_error_message: 'Wrong response from the webhook: 401 Unauthorized', pending_update_count: 3 } }).fetchImpl, now);
    expect(recent.find((c) => /2 daqiqa oldin/.test(c.text))!.level).toBe('fail');
    expect(text(recent)).toMatch(/3 ta update navbatda/);
    const old = await diagnose(env, fakeTelegram({ getMe: goodMe, getWebhookInfo: { ...goodHook, last_error_date: Math.floor(now / 1000) - 7200, last_error_message: 'timeout' } }).fetchImpl, now);
    expect(old.find((c) => /oldin/.test(c.text))!.level).toBe('warn');
  });

  it('the dev plain-chat shortcut is a warning, and a failure in production', async () => {
    const { fetchImpl } = fakeTelegram({ getMe: goodMe, getWebhookInfo: goodHook });
    expect((await diagnose({ ...env, TELEGRAM_DEV_PLAIN_CONNECTION: 'x' }, fetchImpl)).find((c) => /DEV_PLAIN/.test(c.text))!.level).toBe('warn');
    expect((await diagnose({ ...env, TELEGRAM_DEV_PLAIN_CONNECTION: 'x', NODE_ENV: 'production' }, fetchImpl)).find((c) => /DEV_PLAIN/.test(c.text))!.level).toBe('fail');
  });
});

describe('telegram:webhook', () => {
  it('sets the webhook with the secret and all three update types, adding the path once', async () => {
    const { fetchImpl, calls } = fakeTelegram({ setWebhook: true });
    expect(await setWebhook(env, 'https://abc.trycloudflare.com/', fetchImpl)).toBe('https://abc.trycloudflare.com/webhooks/telegram');
    expect(await setWebhook(env, 'https://abc.trycloudflare.com/webhooks/telegram', fetchImpl)).toBe('https://abc.trycloudflare.com/webhooks/telegram');
    expect(calls[0]).toEqual({
      method: 'setWebhook',
      body: { url: 'https://abc.trycloudflare.com/webhooks/telegram', secret_token: 'secret-12345', allowed_updates: ['message', 'business_message', 'business_connection'], drop_pending_updates: false },
    });
  });

  it('refuses http and missing settings', async () => {
    const { fetchImpl } = fakeTelegram({ setWebhook: true });
    await expect(setWebhook(env, 'http://x.example', fetchImpl)).rejects.toThrow(/https/);
    await expect(setWebhook({}, 'https://x.example', fetchImpl)).rejects.toThrow(/TELEGRAM_BOT_TOKEN/);
  });

  it('deletes it', async () => {
    const { fetchImpl, calls } = fakeTelegram({ deleteWebhook: true });
    await deleteWebhook(env, fetchImpl);
    expect(calls[0]!.method).toBe('deleteWebhook');
  });
});

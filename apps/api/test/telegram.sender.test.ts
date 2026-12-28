import { describe, expect, it } from 'vitest';
import { TelegramSender } from '../src/channels/sender/telegram.sender';

const target = { connectionId: 'bc1', externalChatId: '555', text: 'Salom' };
const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('TelegramSender', () => {
  it('posts to sendMessage with the business connection and returns the message id', async () => {
    let seen: { url: string; body: Record<string, unknown> } | undefined;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(init.body as string) };
      return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }));
    }) as unknown as typeof fetch;
    const r = await new TelegramSender('TOKEN', fake).send(target);
    expect(r).toEqual({ externalMessageId: '42' });
    expect(seen!.url).toBe('https://api.telegram.org/botTOKEN/sendMessage');
    expect(seen!.body).toEqual({ business_connection_id: 'bc1', chat_id: 555, text: 'Salom' });
  });

  it('throws on a Telegram error without leaking the bot token', async () => {
    const sender = new TelegramSender('SECRET-TOKEN', reply(400, { ok: false, description: 'chat not found' }));
    const err = await sender.send(target).catch((e: Error) => e);
    expect((err as Error).message).toContain('chat not found');
    expect((err as Error).message).not.toContain('SECRET-TOKEN');
  });
});

describe('TelegramSender dev plain mode', () => {
  it('omits business_connection_id for the dev connection', async () => {
    let body: Record<string, unknown> = {};
    const fake = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    }) as unknown as typeof fetch;
    await new TelegramSender('T', fake, 'dev1').send({ ...target, connectionId: 'dev1' });
    expect(body).toEqual({ chat_id: 555, text: 'Salom' });
  });
});

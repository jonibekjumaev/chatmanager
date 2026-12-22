import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { instagramEvents, instagramToInbound } from '../src/channels/instagram/instagram.adapter';
import { PermanentSendError } from '../src/channels/sender/channel-sender';
import { IG_HUMAN_AGENT_WINDOW_MS, IG_WINDOW_MS, InstagramSender } from '../src/channels/sender/instagram.sender';
import { decryptSecret, encryptSecret } from '../src/crypto/secrets';
import { signatureOk } from '../src/webhooks/instagram.controller';

const KEY = Buffer.alloc(32, 7).toString('base64');
const body = (messaging: unknown[], id = 'IG1') => ({ object: 'instagram', entry: [{ id, messaging }] });
const ev = (over: Record<string, unknown> = {}) => ({
  sender: { id: 'U1' }, recipient: { id: 'IG1' }, timestamp: 1_766_000_000_000,
  message: { mid: 'm1', text: 'Salom' }, ...over,
});

describe('instagram adapter', () => {
  it('turns a customer message into the common shape (timestamp is milliseconds)', () => {
    const [e] = instagramEvents(body([ev()]));
    expect(e.accountId).toBe('IG1');
    expect(instagramToInbound(e)).toMatchObject({
      channel: 'instagram', connectionId: 'IG1', externalChatId: 'U1', externalMessageId: 'm1', text: 'Salom',
      from: { externalUserId: 'U1' },
    });
    expect(instagramToInbound(e)!.sentAt.getTime()).toBe(1_766_000_000_000);
  });

  it('ignores echoes, deleted messages, the shop\'s own messages, reads/reactions and other objects', () => {
    const events = instagramEvents(
      body([
        ev({ message: { mid: 'e', text: 'x', is_echo: true } }),
        ev({ message: { mid: 'd', is_deleted: true } }),
        ev({ sender: { id: 'IG1' } }),
        { sender: { id: 'U1' }, read: { mid: 'm' } },
        ev({ message: { text: 'no id' } }),
        ev({ sender: {} }),
      ]),
    );
    expect(events).toEqual([]);
    expect(instagramEvents({ object: 'page', entry: [{ id: 'x', messaging: [ev()] }] })).toEqual([]);
    expect(instagramEvents({})).toEqual([]);
    expect(instagramEvents(body([ev(), ev({ message: { mid: 'm2', text: 'b' } })]))).toHaveLength(2);
  });

  it('keeps real images/files by url, drops shares without a url, and skips an empty message', () => {
    const [img] = instagramEvents(body([ev({ message: { mid: 'a', attachments: [{ type: 'image', payload: { url: 'https://x/i.jpg' } }, { type: 'share' }, { type: 'audio', payload: { url: 'https://x/a.mp4' } }] } })]));
    expect(instagramToInbound(img)!.attachments).toEqual([{ type: 'image', ref: 'https://x/i.jpg' }, { type: 'file', ref: 'https://x/a.mp4' }]);
    const [empty] = instagramEvents(body([ev({ message: { mid: 'b', text: '  ', attachments: [{ type: 'share' }] } })]));
    expect(instagramToInbound(empty)).toBeNull();
  });

  it('survives a missing timestamp', () => {
    const [e] = instagramEvents(body([ev({ timestamp: undefined })]));
    expect(Math.abs(instagramToInbound(e)!.sentAt.getTime() - Date.now())).toBeLessThan(5000);
  });
});

describe('webhook signature', () => {
  const raw = Buffer.from('{"object":"instagram"}');
  const sig = (b: Buffer, secret = 'app-secret-1') => `sha256=${createHmac('sha256', secret).update(b).digest('hex')}`;
  it('accepts the exact signature only', () => {
    expect(signatureOk(raw, sig(raw), 'app-secret-1')).toBe(true);
    expect(signatureOk(raw, sig(raw, 'other-secret'), 'app-secret-1')).toBe(false);
    expect(signatureOk(Buffer.from('{"object":"instagram" }'), sig(raw), 'app-secret-1')).toBe(false);
    for (const bad of [undefined, '', 'sha256=', 'sha256=zz', 'md5=abc', sig(raw).slice(7), `sha256=${'0'.repeat(63)}`]) {
      expect(signatureOk(raw, bad, 'app-secret-1')).toBe(false);
    }
    expect(signatureOk(undefined, sig(raw), 'app-secret-1')).toBe(false);
  });
});

describe('InstagramSender', () => {
  const NOW = Date.UTC(2026, 11, 22, 12);
  const ago = (ms: number) => new Date(NOW - ms);
  const target = (over = {}) => ({
    tenantId: 't', sentBy: 'ai', lastInboundAt: ago(60_000), connectionId: 'IG1', externalChatId: 'U1', text: 'Salom', ...over,
  });
  const make = (res: () => Response, token: string | null = 'TOKEN') => {
    const f = vi.fn(async () => res());
    return { f, sender: new InstagramSender('https://graph.test/v21.0/', async () => token, f as never, () => NOW) };
  };
  const ok = () => new Response(JSON.stringify({ message_id: 'mid.1', recipient_id: 'U1' }));

  it('replies inside 24h as RESPONSE, token in a header (never in the URL)', async () => {
    const { f, sender } = make(ok);
    expect(await sender.send(target())).toEqual({ externalMessageId: 'mid.1' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.test/v21.0/IG1/messages');
    expect(url).not.toContain('TOKEN');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer TOKEN');
    expect(JSON.parse(init.body as string)).toEqual({ recipient: { id: 'U1' }, message: { text: 'Salom' }, messaging_type: 'RESPONSE' });
  });

  it('window rules: AI only within 24h; a person up to 7 days with the HUMAN_AGENT tag; then never', () => {
    const m = (sentBy: string, age: number) => InstagramSender.mode({ sentBy, lastInboundAt: ago(age) }, NOW);
    expect(m('ai', IG_WINDOW_MS)).toBe('RESPONSE');
    expect(m('agent', IG_WINDOW_MS)).toBe('RESPONSE');
    expect(() => m('ai', IG_WINDOW_MS + 1)).toThrow(PermanentSendError);
    expect(m('agent', IG_WINDOW_MS + 1)).toBe('HUMAN_AGENT');
    expect(m('agent', IG_HUMAN_AGENT_WINDOW_MS)).toBe('HUMAN_AGENT');
    expect(() => m('agent', IG_HUMAN_AGENT_WINDOW_MS + 1)).toThrow(/7 kun/);
    expect(() => InstagramSender.mode({ sentBy: 'agent', lastInboundAt: null }, NOW)).toThrow(/birinchi bo/);
  });

  it('a person answering after 24h sends MESSAGE_TAG + HUMAN_AGENT', async () => {
    const { f, sender } = make(ok);
    await sender.send(target({ sentBy: 'agent', lastInboundAt: ago(3 * 24 * 3600_000) }));
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  });

  it('a closed window fails before any request is made', async () => {
    const { f, sender } = make(ok);
    await expect(sender.send(target({ lastInboundAt: ago(2 * 24 * 3600_000) }))).rejects.toBeInstanceOf(PermanentSendError);
    expect(f).not.toHaveBeenCalled();
  });

  it('no token = permanent; revoked token and bad request = permanent; rate limit and 5xx = retryable', async () => {
    await expect(make(ok, null).sender.send(target())).rejects.toBeInstanceOf(PermanentSendError);
    const err = (status: number, code?: number) => () => new Response(JSON.stringify({ error: { message: 'boom', code } }), { status });
    await expect(make(err(400, 190)).sender.send(target())).rejects.toBeInstanceOf(PermanentSendError);
    await expect(make(err(403)).sender.send(target())).rejects.toBeInstanceOf(PermanentSendError);
    for (const status of [429, 500, 503]) {
      const e = await make(err(status)).sender.send(target()).catch((x) => x);
      expect(e).not.toBeInstanceOf(PermanentSendError);
      expect(e.message).not.toContain('TOKEN');
    }
    const noId = await make(() => new Response('{}')).sender.send(target()).catch((x) => x);
    expect(noId).toBeInstanceOf(Error);
  });
});

describe('secrets', () => {
  it('round-trips, uses a fresh iv each time, and rejects a wrong key or tampering', () => {
    const a = encryptSecret('EAAB-token', KEY);
    expect(a).not.toContain('EAAB');
    expect(encryptSecret('EAAB-token', KEY)).not.toBe(a);
    expect(decryptSecret(a, KEY)).toBe('EAAB-token');
    expect(() => decryptSecret(a, Buffer.alloc(32, 9).toString('base64'))).toThrow();
    const parts = a.split('.');
    parts[3] = Buffer.from('tampered!!').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), KEY)).toThrow();
    expect(() => decryptSecret('garbage', KEY)).toThrow();
  });
  it('refuses a missing or short key', () => {
    expect(() => encryptSecret('x', undefined)).toThrow(/SECRETS_KEY/);
    expect(() => encryptSecret('x', Buffer.alloc(16).toString('base64'))).toThrow(/SECRETS_KEY/);
  });
});

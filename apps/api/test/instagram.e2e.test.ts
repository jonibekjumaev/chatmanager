import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Needs a migrated Postgres and a Redis. Meta's Graph API is a fake fetch: no real calls.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const APP_SECRET = 'meta-app-secret';
const VERIFY = 'my-verify-token';
const KEY = Buffer.alloc(32, 5).toString('base64');
const run_id = Math.random().toString(36).slice(2, 8);

run('Instagram: webhook, ingest and replies', () => {
  let app: INestApplication;
  let owner: Pool;
  let A: string;
  let dbs: import('../src/db/db.service').DbService;
  let ingestMod: typeof import('../src/ingest/ingest.service');
  let adapter: typeof import('../src/channels/instagram/instagram.adapter');
  let sent: { url: string; init: RequestInit }[];
  let published: { name: string; data: any }[];

  const api = () => request(app.getHttpServer());
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const post = (payload: unknown, sign = true, secret = APP_SECRET) => {
    const raw = JSON.stringify(payload);
    const r = api().post('/webhooks/instagram').set('content-type', 'application/json');
    if (sign) r.set('x-hub-signature-256', `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
    return r.send(raw);
  };
  const payload = (mid: string, over: Record<string, unknown> = {}) => ({
    object: 'instagram',
    entry: [{ id: 'IG-A', time: 1, messaging: [{ sender: { id: 'CUST1' }, recipient: { id: 'IG-A' }, timestamp: Date.now(), message: { mid, text: 'Salom' }, ...over }] }],
  });
  const jobFor = async (mid: string) => {
    const { INBOUND_QUEUE_TOKEN } = await import('../src/queue/queue.module');
    return app.get(INBOUND_QUEUE_TOKEN).getJob(`ig-${mid}`);
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      INSTAGRAM_APP_SECRET: APP_SECRET,
      INSTAGRAM_VERIFY_TOKEN: VERIFY,
      SECRETS_KEY: KEY,
      INSTAGRAM_GRAPH_BASE: 'https://graph.test/v21.0',
      AI_ENABLED: 'false',
    });
    const { AppModule } = await import('../src/app.module');
    const { encryptSecret } = await import('../src/crypto/secrets');
    ingestMod = await import('../src/ingest/ingest.service');
    adapter = await import('../src/channels/instagram/instagram.adapter');
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    await owner.query(
      `insert into channel_connections(tenant_id, channel, connection_id, token_encrypted) values ($1,'instagram','IG-A',$2)`,
      [A, encryptSecret('IG-ACCESS-TOKEN', KEY)],
    );
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true });
    await app.init();
    const { DbService } = await import('../src/db/db.service');
    dbs = app.get(DbService);
  });
  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('GET verification', () => {
    it('echoes the challenge only with the right mode and token', async () => {
      const ok = await api().get('/webhooks/instagram').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '12345' });
      expect(ok.status).toBe(200);
      expect(ok.text).toBe('12345');
      for (const bad of [
        { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong-token', 'hub.challenge': '1' },
        { 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1' },
        { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY },
        {},
      ]) expect((await api().get('/webhooks/instagram').query(bad)).status).toBe(403);
    });
  });

  describe('POST webhook', () => {
    it('rejects unsigned, wrongly signed and tampered requests without enqueueing', async () => {
      expect((await post(payload(`u-${run_id}`), false)).status).toBe(401);
      expect((await post(payload(`w-${run_id}`), true, 'wrong-secret')).status).toBe(401);
      const raw = JSON.stringify(payload(`t-${run_id}`));
      const sig = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
      expect((await api().post('/webhooks/instagram').set('content-type', 'application/json').set('x-hub-signature-256', sig).send(raw.replace('Salom', 'Hack'))).status).toBe(401);
      for (const m of ['u', 'w', 't']) expect(await jobFor(`${m}-${run_id}`)).toBeUndefined();
    });

    it('a signed message is enqueued once per message id (Meta retries are harmless)', async () => {
      const mid = `ok-${run_id}`;
      expect((await post(payload(mid))).status).toBe(200);
      expect((await post(payload(mid))).status).toBe(200);
      const job = await jobFor(mid);
      expect(job?.data).toMatchObject({ channel: 'instagram', update: { accountId: 'IG-A', event: { message: { mid } } } });
    });

    it('echoes and non-message events are acknowledged but not enqueued', async () => {
      const mid = `echo-${run_id}`;
      expect((await post(payload(mid, { message: { mid, text: 'mine', is_echo: true } }))).status).toBe(200);
      expect(await jobFor(mid)).toBeUndefined();
      expect((await post({ object: 'page', entry: [] })).status).toBe(200);
    });
  });

  describe('ingest and replies (worker side)', () => {
    const ingest = () =>
      new ingestMod.IngestService(
        dbs,
        { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never,
        { add: async () => undefined } as never,
        { add: async () => undefined } as never,
      );
    const receive = (mid: string, at = new Date()) => {
      const e = adapter.instagramEvents(payload(mid, { timestamp: at.getTime() }) as never)[0];
      return ingest().ingest(adapter.instagramToInbound(e)!, e);
    };
    const outbound = async (fetchImpl: typeof fetch) => {
      const { OutboundService } = await import('../src/outbound/outbound.service');
      const { InstagramSender } = await import('../src/channels/sender/instagram.sender');
      const { InstagramTokenStore } = await import('../src/channels/instagram/instagram-token.store');
      const tokens = new InstagramTokenStore(dbs);
      return new OutboundService(dbs, { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never, {
        instagram: new InstagramSender('https://graph.test/v21.0', (t, a) => tokens.get(t, a), fetchImpl),
      });
    };
    const reply = async (conv: string, sentBy: 'ai' | 'agent') =>
      (await q(
        `insert into messages(tenant_id, conversation_id, channel, direction, sent_by, status, text)
         values ($1,$2,'instagram','out',$3,'pending','Javob') returning id`, [A, conv, sentBy]))[0].id as string;
    const graph = (res: () => Response) =>
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, init });
        return res();
      }) as unknown as typeof fetch;
    const okRes = () => new Response(JSON.stringify({ message_id: 'mid.out' }));
    const hours = (h: number) => new Date(Date.now() - h * 3600_000);

    it('a customer message creates contact, conversation and message on the right shop', async () => {
      published = [];
      const r = await receive(`in1-${run_id}`);
      expect(r.status).toBe('saved');
      expect(r.tenantId).toBe(A);
      const [c] = await q(`select channel, connection_id, external_chat_id from conversations where external_chat_id = 'CUST1'`);
      expect(c).toMatchObject({ channel: 'instagram', connection_id: 'IG-A' });
      expect(published.map((e) => e.name)).toEqual(['message:new', 'conversation:updated']);
      expect((await receive(`in1-${run_id}`)).status).toBe('duplicate');
    });

    it('an unknown Instagram account is not stored anywhere', async () => {
      const e = adapter.instagramEvents({ ...payload(`x-${run_id}`), entry: [{ id: 'IG-UNKNOWN', messaging: payload(`x-${run_id}`).entry[0].messaging }] } as never)[0];
      expect((await ingest().ingest(adapter.instagramToInbound(e)!, e)).status).toBe('unknown_connection');
    });

    it('answers inside the window with the decrypted token and stores the Instagram message id', async () => {
      sent = [];
      await receive(`in2-${run_id}`, hours(1));
      const conv = (await q(`select id from conversations where external_chat_id = 'CUST1'`))[0].id;
      const id = await reply(conv, 'ai');
      expect(await (await outbound(graph(okRes))).deliver({ tenantId: A, messageId: id })).toBe('sent');
      expect(sent[0].url).toBe('https://graph.test/v21.0/IG-A/messages');
      expect((sent[0].init.headers as Record<string, string>).authorization).toBe('Bearer IG-ACCESS-TOKEN');
      expect((await q(`select status, external_message_id from messages where id = $1`, [id]))[0]).toEqual({ status: 'sent', external_message_id: 'mid.out' });
    });

    it('after the 24h window an AI reply fails at once with a reason; a person\'s reply uses the human-agent tag', async () => {
      await owner.query(`truncate messages`);
      sent = [];
      await receive(`in3-${run_id}`, hours(30));
      await owner.query(`update messages set created_at = $1 where direction = 'in'`, [hours(30)]);
      const conv = (await q(`select id from conversations where external_chat_id = 'CUST1'`))[0].id;
      const svc = await outbound(graph(okRes));

      const ai = await reply(conv, 'ai');
      expect(await svc.deliver({ tenantId: A, messageId: ai })).toBe('failed');
      const [row] = await q(`select status, fail_reason from messages where id = $1`, [ai]);
      expect(row.status).toBe('failed');
      expect(row.fail_reason).toMatch(/24 soatlik/);
      expect(sent).toHaveLength(0);
      expect(published.at(-1)!.data.message).toMatchObject({ status: 'failed', failReason: expect.stringMatching(/24 soatlik/) });

      const human = await reply(conv, 'agent');
      expect(await svc.deliver({ tenantId: A, messageId: human })).toBe('sent');
      expect(JSON.parse(sent[0].init.body as string)).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
    });

    it('a revoked token fails permanently with a reason, a Meta outage is retried (thrown)', async () => {
      await owner.query(`truncate messages`);
      await receive(`in4-${run_id}`, hours(1));
      const conv = (await q(`select id from conversations where external_chat_id = 'CUST1'`))[0].id;
      const revoked = await reply(conv, 'agent');
      expect(await (await outbound(graph(() => new Response(JSON.stringify({ error: { code: 190, message: 'expired' } }), { status: 400 })))).deliver({ tenantId: A, messageId: revoked })).toBe('failed');
      expect((await q(`select fail_reason from messages where id = $1`, [revoked]))[0].fail_reason).toMatch(/code 190/);

      const outage = await reply(conv, 'agent');
      await expect((await outbound(graph(() => new Response('{}', { status: 503 })))).deliver({ tenantId: A, messageId: outage })).rejects.toThrow(/503/);
      expect((await q(`select status from messages where id = $1`, [outage]))[0].status).toBe('pending'); // still retryable
    });

    it('a shop without a stored token fails with a clear reason', async () => {
      await owner.query(`update channel_connections set token_encrypted = null where connection_id = 'IG-A'`);
      const conv = (await q(`select id from conversations where external_chat_id = 'CUST1'`))[0].id;
      const id = await reply(conv, 'agent');
      expect(await (await outbound(graph(okRes))).deliver({ tenantId: A, messageId: id })).toBe('failed');
      expect((await q(`select fail_reason from messages where id = $1`, [id]))[0].fail_reason).toMatch(/token/);
    });
  });
});

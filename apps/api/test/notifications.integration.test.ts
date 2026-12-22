import IORedis from 'ioredis';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TelegramApiError } from '../src/channels/telegram-api';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

type Sent = { channel: string; text: string; chatId: string | null };

run('owner notifier', () => {
  let owner: Pool;
  let redis: IORedis;
  let A: string;
  let B: string;
  let conv: string;
  let lead: string;
  let sent: Sent[];
  let published: { name: string; data: any }[];
  let queued: { name: string; data: any; opts: any }[];
  let behaviour: { telegram?: () => Promise<void> };
  let dbs: import('../src/db/db.service').DbService;
  let notifier: import('../src/notifications/owner-notifier.service').OwnerNotifier;
  let outbox: typeof import('../src/notifications/outbox');
  let linkSvc: import('../src/notifications/owner-link.service').OwnerLinkService;
  let StrategyUnavailableError: typeof import('../src/notifications/strategies').StrategyUnavailableError;
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  const makeNotifier = async () => {
    const { OwnerNotifier } = await import('../src/notifications/owner-notifier.service');
    const strategy = (channel: 'telegram' | 'call') => ({
      channel,
      send: async (t: { telegramChatId: string | null }, text: string) => {
        if (channel === 'call') throw new StrategyUnavailableError('stub');
        if (!t.telegramChatId) throw new StrategyUnavailableError('The owner has not connected Telegram yet');
        await behaviour.telegram?.();
        sent.push({ channel, text, chatId: t.telegramChatId });
      },
    });
    return new OwnerNotifier(
      dbs,
      { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never,
      { telegram: strategy('telegram'), call: strategy('call') } as never,
      { add: async (name: string, data: unknown, opts: unknown) => void queued.push({ name, data, opts } as never) } as never,
    );
  };

  const record = async (tenant: string, kind: 'lead' | 'handoff' | 'test', refId: string) =>
    (await dbs.withTenant(tenant, (tx) => outbox.recordNotification(tx, tenant, kind, refId))).id;
  const job = (tenantId: string, notificationId: string) => ({ tenantId, notificationId });
  const row = async (id: string) => (await q('select * from owner_notifications where id=$1', [id]))[0];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      DASHBOARD_ORIGIN: 'https://dash.example.uz',
      TELEGRAM_BOT_TOKEN: '123:TESTTOKEN',
      TELEGRAM_BOT_USERNAME: 'testbot',
    });
    ({ StrategyUnavailableError } = await import('../src/notifications/strategies'));
    outbox = await import('../src/notifications/outbox');
    const { DbService } = await import('../src/db/db.service');
    const { OwnerLinkService } = await import('../src/notifications/owner-link.service');
    dbs = new DbService();
    owner = new Pool({ connectionString: ownerUrl });
    redis = new IORedis(redisUrl!);
    linkSvc = new OwnerLinkService(dbs, redis);
  });

  afterAll(async () => {
    await dbs.onModuleDestroy();
    await owner.end();
    redis.disconnect();
  });

  beforeEach(async () => {
    sent = [];
    published = [];
    queued = [];
    behaviour = {};
    await owner.query('truncate tenants cascade');
    const mk = async (slug: string, chat: string | null) =>
      (await q(`insert into tenants(name, slug, owner_telegram_chat_id) values ($1,$1,$2) returning id`, [`Shop ${slug}`, chat]))[0].id;
    A = await mk('a', '777');
    B = await mk('b', '888');
    const contact = (await q(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram','1','Ali') returning id`, [A]))[0].id;
    conv = (await q(`insert into conversations(tenant_id, contact_id, channel, external_chat_id, connection_id, mode) values ($1,$2,'telegram','1','bc-1','ai') returning id`, [A, contact]))[0].id;
    const product = (await q(`insert into products(tenant_id, name, import_key, content_hash) values ($1,'Napoleon tort','napoleon tort','h') returning id`, [A]))[0].id;
    lead = (await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, product_id, note) values ($1,$2,$3,'Ali <b>','+998901234567',$4,'ertaga 5 da') returning id`, [A, conv, contact, product]))[0].id;
    notifier = await makeNotifier();
  });

  describe('outbox', () => {
    it('records the same event once: a retried job does not create a second alert', async () => {
      const first = await dbs.withTenant(A, (tx) => outbox.recordNotification(tx, A, 'lead', lead));
      const again = await dbs.withTenant(A, (tx) => outbox.recordNotification(tx, A, 'lead', lead));
      expect(first.created).toBe(true);
      expect(again).toEqual({ id: first.id, created: false });
      expect(await q('select 1 from owner_notifications')).toHaveLength(1);
    });

    it('is rolled back together with the transaction that wrote it', async () => {
      await dbs
        .withTenant(A, async (tx) => {
          await outbox.recordNotification(tx, A, 'lead', lead);
          throw new Error('boom');
        })
        .catch(() => undefined);
      expect(await q('select 1 from owner_notifications')).toHaveLength(0);
    });

    it('dispatch uses a deterministic job id and swallows queue outages', async () => {
      await outbox.dispatchNotification({ add: async (n: string, d: unknown, o: unknown) => void queued.push({ name: n, data: d, opts: o } as never) } as never, A, 'n1');
      expect(queued[0].opts.jobId).toBe('notify-n1');
      const warnings: string[] = [];
      await expect(
        outbox.dispatchNotification({ add: async () => { throw new Error('redis down'); } } as never, A, 'n1', { warn: (m) => warnings.push(m) }),
      ).resolves.toBeUndefined();
      expect(warnings[0]).toMatch(/sweeper/);
    });
  });

  describe('delivery', () => {
    it('sends a lead to the owner chat with escaped details, product and chat link, then marks it sent', async () => {
      const id = await record(A, 'lead', lead);
      expect(await notifier.deliver(job(A, id))).toBe('sent');
      expect(sent).toHaveLength(1);
      expect(sent[0].chatId).toBe('777');
      expect(sent[0].text).toContain('Ali &lt;b&gt;');
      expect(sent[0].text).toContain('+998901234567');
      expect(sent[0].text).toContain('Napoleon tort');
      expect(sent[0].text).toContain(`https://dash.example.uz/inbox/${conv}`);
      const r = await row(id);
      expect(r).toMatchObject({ status: 'sent', channel: 'telegram', attempts: 1, last_error: null });
      expect(r.sent_at).not.toBeNull();
    });

    it('is idempotent: delivering the same notification twice sends once', async () => {
      const id = await record(A, 'lead', lead);
      await notifier.deliver(job(A, id));
      expect(await notifier.deliver(job(A, id))).toBe('skipped');
      expect(sent).toHaveLength(1);
    });

    it('two workers racing on one notification send once (row lock, skip locked)', async () => {
      const id = await record(A, 'lead', lead);
      behaviour.telegram = () => new Promise((r) => setTimeout(r, 150));
      const results = await Promise.all([notifier.deliver(job(A, id)), notifier.deliver(job(A, id))]);
      expect(results.sort()).toEqual(['sent', 'skipped']);
      expect(sent).toHaveLength(1);
    });

    it('keeps the notification pending and rethrows on a temporary failure, then succeeds on retry', async () => {
      const id = await record(A, 'lead', lead);
      behaviour.telegram = async () => { throw new TelegramApiError('sendMessage', 502, 'bad gateway'); };
      await expect(notifier.deliver(job(A, id))).rejects.toThrow(/502/);
      let r = await row(id);
      expect(r).toMatchObject({ status: 'pending', attempts: 1 });
      expect(r.last_error).toMatch(/502/);

      behaviour.telegram = undefined;
      expect(await notifier.deliver(job(A, id))).toBe('sent');
      r = await row(id);
      expect(r).toMatchObject({ status: 'sent', attempts: 2, last_error: null });
    });

    it('does not retry a permanent failure, records why, and tells the dashboard', async () => {
      const id = await record(A, 'lead', lead);
      behaviour.telegram = async () => { throw new TelegramApiError('sendMessage', 403, 'bot was blocked by the user'); };
      expect(await notifier.deliver(job(A, id))).toBe('failed');
      expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1 });
      expect((await row(id)).last_error).toMatch(/blocked/);
      expect(published).toEqual([{ name: 'notify:failed', data: expect.objectContaining({ kind: 'lead', reason: expect.stringMatching(/blocked/) }) }]);
      // and a later job for the same row does nothing
      expect(await notifier.deliver(job(A, id))).toBe('skipped');
    });

    it('fails visibly when the owner never connected Telegram', async () => {
      await owner.query('update tenants set owner_telegram_chat_id = null where id=$1', [A]);
      const id = await record(A, 'lead', lead);
      expect(await notifier.deliver(job(A, id))).toBe('failed');
      expect((await row(id)).last_error).toMatch(/not connected Telegram/);
      expect(published[0].name).toBe('notify:failed');
    });

    it('falls back to Telegram when the chosen call strategy is only a stub', async () => {
      await owner.query(`update tenants set notify_channel='call', owner_phone='+998901234567' where id=$1`, [A]);
      const id = await record(A, 'lead', lead);
      expect(await notifier.deliver(job(A, id))).toBe('sent');
      expect(sent).toHaveLength(1);
      expect((await row(id)).channel).toBe('telegram'); // the channel it was really delivered by
    });

    it('a lead deleted before delivery fails cleanly instead of retrying forever', async () => {
      const id = await record(A, 'lead', lead);
      await owner.query('delete from leads where id=$1', [lead]);
      expect(await notifier.deliver(job(A, id))).toBe('failed');
      expect(sent).toHaveLength(0);
    });

    it('never delivers another shop\'s notification (row level security)', async () => {
      const id = await record(A, 'lead', lead);
      expect(await notifier.deliver(job(B, id))).toBe('skipped');
      expect(sent).toHaveLength(0);
      expect((await row(id)).status).toBe('pending');
    });

    it('markFailed closes a notification the queue gave up on, but never overwrites a sent one', async () => {
      const id = await record(A, 'lead', lead);
      await notifier.markFailed(job(A, id), new Error('gave up after 10 attempts'));
      expect(await row(id)).toMatchObject({ status: 'failed' });
      expect(published).toHaveLength(1);

      const sentId = await record(A, 'test', 't1');
      await notifier.deliver(job(A, sentId));
      published.length = 0;
      await notifier.markFailed(job(A, sentId), new Error('late'));
      expect((await row(sentId)).status).toBe('sent');
      expect(published).toHaveLength(0);
    });
  });

  describe('handoff alert', () => {
    it('tells the owner why the AI stopped and what the customer last wrote', async () => {
      await q(`insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text) values ($1,$2,'telegram','m1','in','customer','received','Chegirma bormi?')`, [A, conv]);
      await q(`update conversations set mode='human', handoff_reason=$2, handoff_at=now() where id=$1`, [conv, 'Narxni kelishmoqchi']);
      const id = await record(A, 'handoff', `${conv}:2026-01-01T00:00:00.000Z`);
      expect(await notifier.deliver(job(A, id))).toBe('sent');
      expect(sent[0].text).toContain('Narxni kelishmoqchi');
      expect(sent[0].text).toContain('Chegirma bormi?');
      expect(sent[0].text).toContain('Ali');
    });
  });

  describe('sweeper', () => {
    it('re-queues notifications stuck in pending, but not fresh, sent or other shops\' hidden ones', async () => {
      const stale = await record(A, 'lead', lead);
      const fresh = await record(A, 'test', 'fresh');
      const done = await record(A, 'test', 'done');
      await notifier.deliver(job(A, done));
      await owner.query(`update owner_notifications set updated_at = now() - interval '10 minutes' where id = any($1)`, [[stale, done]]);

      expect(await notifier.sweep(120, 100)).toBe(1);
      expect(queued).toHaveLength(1);
      expect(queued[0].data).toEqual({ tenantId: A, notificationId: stale });
      expect(queued.some((j) => j.data.notificationId === fresh)).toBe(false);
      // not the deterministic id: a finished job with that id would make `add` a no-op
      expect(queued[0].opts.jobId).not.toBe(`notify-${stale}`);
    });

    it('exposes ids only: the app role cannot read other shops\' notification contents', async () => {
      await record(A, 'lead', lead);
      const asApp = new Pool({ connectionString: appUrl });
      try {
        expect((await asApp.query('select * from owner_notifications')).rows).toHaveLength(0); // no tenant set: fails closed
      } finally {
        await asApp.end();
      }
    });
  });

  describe('connecting the owner chat', () => {
    const start = (text: string, chatId = 4242, type = 'private') => ({ update_id: 1, message: { text, chat: { id: chatId, type } } });
    let confirmations: string[];
    beforeEach(() => {
      confirmations = [];
      linkSvc.fetchImpl = (async (_u: unknown, init: RequestInit) => {
        confirmations.push(JSON.parse(init.body as string).text);
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
      }) as never;
    });

    it('issues a deep link; pressing Start stores the chat id and confirms', async () => {
      const link = await linkSvc.issue(B);
      expect(link!.url).toMatch(/^https:\/\/t\.me\/testbot\?start=[A-Za-z0-9_-]{32}$/);
      const token = link!.url.split('start=')[1];
      expect(await linkSvc.tryHandle(start(`/start ${token}`))).toBe(true);
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [B]))[0].owner_telegram_chat_id).toBe('4242');
      // the other shop is untouched
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [A]))[0].owner_telegram_chat_id).toBe('777');
      expect(confirmations[0]).toContain('Shop b');
    });

    it('a token works once', async () => {
      const token = (await linkSvc.issue(B))!.url.split('start=')[1];
      await linkSvc.tryHandle(start(`/start ${token}`, 1));
      expect(await linkSvc.tryHandle(start(`/start ${token}`, 2))).toBe(true); // ours, but rejected
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [B]))[0].owner_telegram_chat_id).toBe('1');
      expect(confirmations[1]).toMatch(/eskirgan/);
    });

    it('ignores everything that is not a private /start with a token', async () => {
      const token = (await linkSvc.issue(B))!.url.split('start=')[1];
      expect(await linkSvc.tryHandle(start(`/start ${token}`, 5, 'group'))).toBe(false);
      expect(await linkSvc.tryHandle(start('/start'))).toBe(false);
      expect(await linkSvc.tryHandle(start('salom'))).toBe(false);
      expect(await linkSvc.tryHandle({ update_id: 2, business_message: {} })).toBe(false);
      expect(await linkSvc.tryHandle(null)).toBe(false);
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [B]))[0].owner_telegram_chat_id).toBe('888');
    });

    it('an unknown or expired token cannot connect anything', async () => {
      expect(await linkSvc.tryHandle(start('/start ' + 'x'.repeat(32)))).toBe(true);
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [A]))[0].owner_telegram_chat_id).toBe('777');
    });
  });
});

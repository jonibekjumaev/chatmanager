import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

run('leads and notify settings API', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: IORedis;
  let A: string;
  let B: string;
  let tokenOwnerA: string;
  let tokenAgentA: string;
  let tokenOwnerB: string;
  let leadsA: string[] = [];
  let leadB: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      TELEGRAM_BOT_TOKEN: '123:TESTTOKEN',
      TELEGRAM_BOT_USERNAME: 'testbot',
    });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    redis = new IORedis(redisUrl!);
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    const mk = async (slug: string) => {
      const t = (await q(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug]))[0].id;
      await q(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [t, hash]);
      await q(`insert into users(tenant_id, login, name, role, password_hash) values ($1,'agent','Agent','agent',$2)`, [t, hash]);
      return t as string;
    };
    A = await mk('shop-a');
    B = await mk('shop-b');
    // 5 leads in A with mixed statuses, oldest first
    for (let i = 1; i <= 5; i++) {
      leadsA.push(
        (await q(`insert into leads(tenant_id, name, phone, status) values ($1,$2,'+99890000000'||$3,$4) returning id`, [A, `Mijoz ${i}`, i, i % 2 ? 'new' : 'contacted']))[0].id,
      );
    }
    leadB = (await q(`insert into leads(tenant_id, name, phone) values ($1,'Boshqa','+998900000099') returning id`, [B]))[0].id;

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    tokenOwnerA = await login('shop-a', 'owner');
    tokenAgentA = await login('shop-a', 'agent');
    tokenOwnerB = await login('shop-b', 'owner');
  });

  afterAll(async () => {
    // remove the test jobs this file put on the real queue
    const cleanup = new Queue('owner-notify', { connection: redis });
    await cleanup.obliterate({ force: true }).catch(() => undefined);
    await cleanup.close();
    await app?.close();
    await owner?.end();
    redis.disconnect();
  });

  describe('leads', () => {
    it('requires login', async () => {
      expect((await api().get('/leads')).status).toBe(401);
    });

    it('lists only this shop\'s leads, newest first', async () => {
      const r = await api().get('/leads').set(auth(tokenOwnerA));
      expect(r.status).toBe(200);
      expect(r.body.items.map((l: any) => l.name)).toEqual(['Mijoz 5', 'Mijoz 4', 'Mijoz 3', 'Mijoz 2', 'Mijoz 1']);
      expect(r.body.nextCursor).toBeNull();
      const other = await api().get('/leads').set(auth(tokenOwnerB));
      expect(other.body.items.map((l: any) => l.name)).toEqual(['Boshqa']);
    });

    it('paginates with a cursor without gaps or repeats', async () => {
      const p1 = (await api().get('/leads?limit=2').set(auth(tokenOwnerA))).body;
      expect(p1.items).toHaveLength(2);
      expect(p1.nextCursor).toBeTruthy();
      const p2 = (await api().get(`/leads?limit=2&cursor=${p1.nextCursor}`).set(auth(tokenOwnerA))).body;
      const p3 = (await api().get(`/leads?limit=2&cursor=${p2.nextCursor}`).set(auth(tokenOwnerA))).body;
      const names = [...p1.items, ...p2.items, ...p3.items].map((l: any) => l.name);
      expect(names).toEqual(['Mijoz 5', 'Mijoz 4', 'Mijoz 3', 'Mijoz 2', 'Mijoz 1']);
      expect(p3.nextCursor).toBeNull();
    });

    it('filters by status and validates the query', async () => {
      const r = await api().get('/leads?status=contacted').set(auth(tokenOwnerA));
      expect(r.body.items.map((l: any) => l.name)).toEqual(['Mijoz 4', 'Mijoz 2']);
      expect((await api().get('/leads?status=bogus').set(auth(tokenOwnerA))).status).toBe(400);
      expect((await api().get('/leads?limit=1000').set(auth(tokenOwnerA))).status).toBe(400);
    });

    it('reads one lead; another shop\'s lead is a 404, not a leak', async () => {
      expect((await api().get(`/leads/${leadsA[0]}`).set(auth(tokenOwnerA))).body.name).toBe('Mijoz 1');
      expect((await api().get(`/leads/${leadB}`).set(auth(tokenOwnerA))).status).toBe(404);
      expect((await api().get('/leads/not-a-uuid').set(auth(tokenOwnerA))).status).toBe(400);
    });

    it('updates status and note (agents too), and rejects bad input', async () => {
      const r = await api().patch(`/leads/${leadsA[0]}`).set(auth(tokenAgentA)).send({ status: 'won', note: '  yetkazildi ' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ status: 'won', note: 'yetkazildi' });
      expect((await api().patch(`/leads/${leadsA[0]}`).set(auth(tokenAgentA)).send({ status: 'bogus' })).status).toBe(400);
      expect((await api().patch(`/leads/${leadsA[0]}`).set(auth(tokenAgentA)).send({})).status).toBe(400);
      // fields that must never be editable through this endpoint
      expect((await api().patch(`/leads/${leadsA[0]}`).set(auth(tokenAgentA)).send({ phone: '+998900000000', tenantId: B })).status).toBe(400);
      expect((await q('select tenant_id from leads where id=$1', [leadsA[0]]))[0].tenant_id).toBe(A);
    });

    it('cannot update another shop\'s lead', async () => {
      const r = await api().patch(`/leads/${leadB}`).set(auth(tokenOwnerA)).send({ status: 'lost' });
      expect(r.status).toBe(404);
      expect((await q('select status from leads where id=$1', [leadB]))[0].status).toBe('new');
    });
  });

  describe('notify settings', () => {
    it('shows the defaults', async () => {
      const r = await api().get('/notify-settings').set(auth(tokenOwnerA));
      expect(r.body).toEqual({ channel: 'telegram', phone: null, telegramConnected: false, botConfigured: true, canLink: true });
    });

    it('only the owner can change settings', async () => {
      expect((await api().patch('/notify-settings').set(auth(tokenAgentA)).send({ channel: 'telegram' })).status).toBe(403);
      expect((await api().post('/notify-settings/telegram-link').set(auth(tokenAgentA))).status).toBe(403);
      expect((await api().post('/notify-settings/test').set(auth(tokenAgentA))).status).toBe(403);
      expect((await api().delete('/notify-settings/telegram').set(auth(tokenAgentA))).status).toBe(403);
    });

    it('normalises the phone number and rejects garbage', async () => {
      const ok = await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ phone: '90 123 45 67' });
      expect(ok.body.phone).toBe('+998901234567');
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ phone: '12345' })).status).toBe(400);
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({})).status).toBe(400);
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ channel: 'sms' })).status).toBe(400);
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ ownerTelegramChatId: '1' })).status).toBe(400);
    });

    it('does not allow "call" without a phone number, and allows it with one', async () => {
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerB)).send({ channel: 'call' })).status).toBe(400);
      const r = await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ channel: 'call' });
      expect(r.status).toBe(200);
      expect(r.body.channel).toBe('call');
      // removing the number while "call" is selected is refused too
      expect((await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ phone: null })).status).toBe(400);
      await api().patch('/notify-settings').set(auth(tokenOwnerA)).send({ channel: 'telegram' });
    });

    it('settings are per shop', async () => {
      expect((await api().get('/notify-settings').set(auth(tokenOwnerB))).body.phone).toBeNull();
    });

    it('test message needs a connected Telegram first', async () => {
      expect((await api().post('/notify-settings/test').set(auth(tokenOwnerA))).status).toBe(409);
    });

    it('hands out a one-time link that connects only the shop that asked for it', async () => {
      const r = await api().post('/notify-settings/telegram-link').set(auth(tokenOwnerA));
      expect(r.status).toBe(200);
      expect(r.body.url).toMatch(/^https:\/\/t\.me\/testbot\?start=/);
      const token = r.body.url.split('start=')[1];
      expect(await redis.get(`cm:owner-link:${token}`)).toBe(A);
      expect(await redis.ttl(`cm:owner-link:${token}`)).toBeGreaterThan(0);
    });

    it('queues a real notification for the test message once Telegram is connected', async () => {
      await q(`update tenants set owner_telegram_chat_id='777' where id=$1`, [A]);
      expect((await api().get('/notify-settings').set(auth(tokenOwnerA))).body.telegramConnected).toBe(true);
      const r = await api().post('/notify-settings/test').set(auth(tokenOwnerA));
      expect(r.status).toBe(202);
      const rows = await q(`select kind, status from owner_notifications where tenant_id=$1`, [A]);
      expect(rows).toEqual([{ kind: 'test', status: 'pending' }]);
      const queue = new Queue('owner-notify', { connection: redis });
      const job = await queue.getJob(`notify-${r.body.notificationId}`);
      expect(job?.data).toEqual({ tenantId: A, notificationId: r.body.notificationId });
      await queue.close();
    });

    it('lists notification history for this shop only', async () => {
      const mine = (await api().get('/notify-settings/history').set(auth(tokenOwnerA))).body.items;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ kind: 'test', status: 'pending', attempts: 0 });
      expect((await api().get('/notify-settings/history').set(auth(tokenOwnerB))).body.items).toHaveLength(0);
    });

    it('disconnecting Telegram clears the chat', async () => {
      const r = await api().delete('/notify-settings/telegram').set(auth(tokenOwnerA));
      expect(r.body.telegramConnected).toBe(false);
      expect((await q('select owner_telegram_chat_id from tenants where id=$1', [A]))[0].owner_telegram_chat_id).toBeNull();
    });
  });
});

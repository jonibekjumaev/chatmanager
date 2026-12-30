import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedUser } from './seed';

// Needs a migrated Postgres and a Redis. Skipped unless all three URLs are set.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const PW = 'correct horse battery';

run('Telegram Business connection and setup checklist', () => {
  let app: INestApplication;
  let owner: Pool;
  let biz: import('../src/channels/telegram/business-connection.service').BusinessConnectionService;
  let sent: { chat_id: number; text: string }[];
  let A: string;
  let B: string;

  const api = () => request(app.getHttpServer());
  const token = async (login: string, shop: string) => (await api().post('/auth/login').send({ shop, login, password: PW })).body.accessToken as string;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const update = (id: string, chat: number, extra: object = {}) => ({
    update_id: 1,
    business_connection: { id, user: { id: chat }, user_chat_id: chat, is_enabled: true, ...extra },
  });
  const connections = async () => (await owner.query(`select tenant_id, connection_id, status from channel_connections order by connection_id`)).rows;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      DASHBOARD_ORIGIN: 'http://localhost:3001',
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_BOT_USERNAME: 'testbot',
      THROTTLE_DISABLED: 'true',
    });
    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/auth/password');
    const { BusinessConnectionService } = await import('../src/channels/telegram/business-connection.service');
    const { DbService } = await import('../src/db/db.service');
    owner = new Pool({ connectionString: ownerUrl });
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
    biz = new BusinessConnectionService(app.get(DbService));
    biz.fetchImpl = (async (_u: unknown, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    await owner.query('truncate tenants, users cascade');
    A = (await owner.query(`insert into tenants(name, slug, owner_telegram_chat_id) values ('Shop A','shop-a','5001') returning id`)).rows[0].id;
    B = (await owner.query(`insert into tenants(name, slug, owner_telegram_chat_id) values ('Shop B','shop-b','5002') returning id`)).rows[0].id;
    await owner.query(`insert into agent_configs(tenant_id, business_name) values ($1,'Shop A'),($2,'Shop B')`, [A, B]);
    const hash = await hashPassword(PW);
    await seedUser(owner, A, 'owner', 'Owner A', 'owner', hash);
    await seedUser(owner, A, 'op', 'Op A', 'operator', hash);
    await seedUser(owner, B, 'owner', 'Owner B', 'owner', hash);
  });

  beforeEach(async () => {
    sent = [];
    await owner.query('delete from channel_connections');
    await owner.query(`update tenants set onboarding_dismissed_at = null`);
    await owner.query(`delete from products`);
    await owner.query(`update agent_configs set version = 1`);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('business_connection update', () => {
    it('connects the shop whose owner chat it came from, and tells the owner', async () => {
      expect(await biz.tryHandle(update('bc-A', 5001))).toBe(true);
      expect(await connections()).toEqual([{ tenant_id: A, connection_id: 'bc-A', status: 'active' }]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ chat_id: 5001 });
      expect(sent[0].text).toMatch(/ulandi/);
    });

    it('an incoming customer message for that connection now finds the shop', async () => {
      await biz.tryHandle(update('bc-A', 5001));
      const r = await owner.query(`select resolve_tenant('telegram','bc-A') as t`);
      expect(r.rows[0].t).toBe(A);
    });

    it('is idempotent and the second shop gets its own', async () => {
      await biz.tryHandle(update('bc-A', 5001));
      await biz.tryHandle(update('bc-A', 5001));
      await biz.tryHandle(update('bc-B', 5002));
      expect((await connections()).map((c) => `${c.tenant_id === A ? 'A' : 'B'}:${c.connection_id}`)).toEqual(['A:bc-A', 'B:bc-B']);
    });

    it('switching the bot off (or its reply right) makes the connection inactive', async () => {
      await biz.tryHandle(update('bc-A', 5001));
      await biz.tryHandle(update('bc-A', 5001, { is_enabled: false }));
      expect((await connections())[0].status).toBe('inactive');
      expect((await owner.query(`select resolve_tenant('telegram','bc-A') as t`)).rows[0].t).toBeNull();
      await biz.tryHandle(update('bc-A', 5001, { rights: { can_reply: false } }));
      expect((await connections())[0].status).toBe('inactive');
      await biz.tryHandle(update('bc-A', 5001));
      expect((await connections())[0].status).toBe('active');
    });

    it('a Telegram account that is not linked to any shop connects nothing', async () => {
      await biz.tryHandle(update('bc-X', 9999));
      expect(await connections()).toEqual([]);
      expect(sent[0].text).toMatch(/hech qaysi do‘konga ulanmagan/);
    });

    it('a connection of another shop is never taken over', async () => {
      await biz.tryHandle(update('bc-A', 5001));
      sent = [];
      await biz.tryHandle(update('bc-A', 5002)); // B's owner presents A's connection id
      expect(await connections()).toEqual([{ tenant_id: A, connection_id: 'bc-A', status: 'active' }]);
      expect(sent[0].text).toMatch(/boshqa do‘konga/);
      // and B cannot switch it off either
      await biz.tryHandle(update('bc-A', 5002, { is_enabled: false }));
      expect((await connections())[0].status).toBe('active');
    });

    it('one Telegram account that owns two shops is refused, not guessed', async () => {
      await owner.query(`update tenants set owner_telegram_chat_id = '5001' where id = $1`, [B]);
      await biz.tryHandle(update('bc-A', 5001));
      expect(await connections()).toEqual([]);
      expect(sent[0].text).toMatch(/bir nechta do‘kon/);
      await owner.query(`update tenants set owner_telegram_chat_id = '5002' where id = $1`, [B]);
    });

    it('ignores other updates and malformed business_connection ones', async () => {
      expect(await biz.tryHandle({ update_id: 2, message: { text: 'hi' } })).toBe(false);
      expect(await biz.tryHandle({ update_id: 3, business_connection: { id: 'x' } })).toBe(true);
      expect(await connections()).toEqual([]);
    });
  });

  describe('GET /onboarding', () => {
    it('derives each step from the data and follows later changes', async () => {
      const t = await token('owner', 'shop-a');
      const get = async () => (await api().get('/onboarding').set(bearer(t))).body;
      expect((await get()).botUsername).toBe('testbot');
      expect((await get()).steps).toEqual([
        { key: 'owner_telegram', done: true },
        { key: 'business', done: false },
        { key: 'catalog', done: false },
        { key: 'agent', done: false },
      ]);
      await biz.tryHandle(update('bc-A', 5001));
      await owner.query(`insert into products(tenant_id, import_key, name, content_hash) values ($1,'k','Tort','h')`, [A]);
      await owner.query(`update agent_configs set version = 2 where tenant_id = $1`, [A]);
      const done = await get();
      expect(done.steps.every((s: { done: boolean }) => s.done)).toBe(true);
      expect(done.complete).toBe(true);
      await owner.query(`delete from products`);
      expect((await get()).complete).toBe(false);
      await owner.query(`update tenants set owner_telegram_chat_id = null where id = $1`, [A]);
      expect((await get()).steps[0]).toEqual({ key: 'owner_telegram', done: false });
      await owner.query(`update tenants set owner_telegram_chat_id = '5001' where id = $1`, [A]);
    });

    it('one shop never sees another shop\'s progress', async () => {
      await owner.query(`insert into products(tenant_id, import_key, name, content_hash) values ($1,'k','Tort','h')`, [A]);
      await biz.tryHandle(update('bc-A', 5001));
      const b = (await api().get('/onboarding').set(bearer(await token('owner', 'shop-b')))).body;
      expect(b.steps.map((s: { done: boolean }) => s.done)).toEqual([true, false, false, false]);
    });

    it('can be dismissed and reopened; operators may not use it', async () => {
      const t = await token('owner', 'shop-a');
      expect((await api().post('/onboarding/dismiss').set(bearer(t))).body.dismissed).toBe(true);
      expect((await api().get('/onboarding').set(bearer(t))).body.dismissed).toBe(true);
      expect((await api().delete('/onboarding/dismiss').set(bearer(t))).body.dismissed).toBe(false);
      const op = await token('op', 'shop-a');
      expect((await api().get('/onboarding').set(bearer(op))).status).toBe(403);
      expect((await api().get('/onboarding')).status).toBe(401);
    });
  });
});

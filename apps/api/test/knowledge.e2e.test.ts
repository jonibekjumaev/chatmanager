import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

run('knowledge API and auto-return setting', () => {
  let app: INestApplication;
  let owner: Pool;
  let tokenOwnerA: string;
  let tokenAgentA: string;
  let tokenOwnerB: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
    });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    for (const slug of ['shop-a', 'shop-b']) {
      const t = (await owner.query(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug])).rows[0].id;
      await owner.query(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [t, hash]);
      await owner.query(`insert into users(tenant_id, login, name, role, password_hash) values ($1,'agent','Agent','agent',$2)`, [t, hash]);
    }
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    tokenOwnerA = await login('shop-a', 'owner');
    tokenAgentA = await login('shop-a', 'agent');
    tokenOwnerB = await login('shop-b', 'owner');
  });
  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('/knowledge', () => {
    let id: string;
    it('requires a login', async () => {
      expect((await api().get('/knowledge')).status).toBe(401);
    });
    it('the owner creates, lists, edits and deletes entries', async () => {
      const c = await api().post('/knowledge').set(auth(tokenOwnerA)).send({ title: '  Yetkazib berish ', content: 'Termiz bo‘ylab 20 000 so‘m' });
      expect(c.status).toBe(201);
      expect(c.body).toMatchObject({ title: 'Yetkazib berish', content: 'Termiz bo‘ylab 20 000 so‘m' });
      id = c.body.id;
      const l = await api().get('/knowledge').set(auth(tokenOwnerA));
      expect(l.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
      expect(l.body.limits).toMatchObject({ title: 120, content: 1500, perShop: 100 });
      const u = await api().put(`/knowledge/${id}`).set(auth(tokenOwnerA)).send({ title: 'Yetkazib berish', content: 'Bepul' });
      expect(u.body.content).toBe('Bepul');
    });
    it('staff can read but not change', async () => {
      expect((await api().get('/knowledge').set(auth(tokenAgentA))).body.items).toHaveLength(1);
      expect((await api().post('/knowledge').set(auth(tokenAgentA)).send({ title: 'x', content: 'y' })).status).toBe(403);
      expect((await api().put(`/knowledge/${id}`).set(auth(tokenAgentA)).send({ title: 'x', content: 'y' })).status).toBe(403);
      expect((await api().delete(`/knowledge/${id}`).set(auth(tokenAgentA))).status).toBe(403);
    });
    it('validates input', async () => {
      const bad = [{}, { title: '', content: 'x' }, { title: 'x', content: '   ' }, { title: 'x'.repeat(121), content: 'y' }, { title: 'x', content: 'y'.repeat(1501) }];
      for (const b of bad) expect((await api().post('/knowledge').set(auth(tokenOwnerA)).send(b)).status).toBe(400);
      expect((await api().put('/knowledge/not-a-uuid').set(auth(tokenOwnerA)).send({ title: 'x', content: 'y' })).status).toBe(400);
    });
    it('another shop sees nothing and cannot touch it', async () => {
      expect((await api().get('/knowledge').set(auth(tokenOwnerB))).body.items).toEqual([]);
      expect((await api().put(`/knowledge/${id}`).set(auth(tokenOwnerB)).send({ title: 'x', content: 'y' })).status).toBe(404);
      expect((await api().delete(`/knowledge/${id}`).set(auth(tokenOwnerB))).status).toBe(404);
    });
    it('delete answers 204 and the entry is gone', async () => {
      expect((await api().delete(`/knowledge/${id}`).set(auth(tokenOwnerA))).status).toBe(204);
      expect((await api().get('/knowledge').set(auth(tokenOwnerA))).body.items).toEqual([]);
    });
  });

  describe('agent-config autoReturnMinutes', () => {
    const put = (body: object, t = tokenOwnerA) => api().put('/agent-config').set(auth(t)).send({ businessName: 'Termiz Tort', ...body });
    it('is off by default and can be set, changed and turned off', async () => {
      expect((await put({})).body.autoReturnMinutes).toBeNull();
      expect((await put({ autoReturnMinutes: 30 })).body.autoReturnMinutes).toBe(30);
      expect((await api().get('/agent-config').set(auth(tokenOwnerA))).body.autoReturnMinutes).toBe(30);
      expect((await put({ autoReturnMinutes: null })).body.autoReturnMinutes).toBeNull();
    });
    it('rejects values outside 5 minutes..24 hours and non-integers', async () => {
      for (const v of [0, 4, 1441, 10.5, '30', -1]) expect((await put({ autoReturnMinutes: v })).status).toBe(400);
    });
    it('staff cannot change it', async () => {
      expect((await put({ autoReturnMinutes: 30 }, tokenAgentA)).status).toBe(403);
    });
  });
});

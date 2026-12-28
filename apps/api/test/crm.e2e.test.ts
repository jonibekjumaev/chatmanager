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

run('CRM API', () => {
  let app: INestApplication;
  let owner: Pool;
  let tOwner: string;
  let tStaff: string;
  let tOther: string;
  let cust: string;
  let lead: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      TELEGRAM_BOT_USERNAME: 'shopbot',
    });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    const ids: string[] = [];
    for (const slug of ['shop-a', 'shop-b']) {
      const t = (await q(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug]))[0].id;
      ids.push(t);
      await q(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','O',$2)`, [t, hash]);
      await q(`insert into users(tenant_id, login, name, role, password_hash) values ($1,'agent','A','agent',$2)`, [t, hash]);
    }
    cust = (await q(`insert into contacts(tenant_id, channel, external_user_id, name, marketing_opt_in, bot_chat_id) values ($1,'telegram','1','Ali',true,'99') returning id`, [ids[0]]))[0].id;
    lead = (await q(`insert into leads(tenant_id, contact_id, name, phone) values ($1,$2,'Ali','+998901234567') returning id`, [ids[0], cust]))[0].id;
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    tOwner = await login('shop-a', 'owner');
    tStaff = await login('shop-a', 'agent');
    tOther = await login('shop-b', 'owner');
  });
  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('requires a login everywhere', async () => {
    for (const p of ['/crm/customers', '/crm/segments', '/campaigns', '/campaigns/preview?audience=all']) {
      expect((await api().get(p)).status).toBe(401);
    }
  });

  describe('customers and orders', () => {
    it('lists customers with stats; staff can read; another shop sees nothing', async () => {
      expect((await api().get('/crm/customers').set(as(tStaff))).body).toMatchObject({ total: 1, items: [{ id: cust, orders: 0, segment: null, canReceiveCampaigns: true }] });
      expect((await api().get('/crm/customers').set(as(tOther))).body.total).toBe(0);
      expect((await api().get(`/crm/customers/${cust}`).set(as(tOther))).status).toBe(404);
    });

    it('validates the query', async () => {
      for (const qs of ['segment=vip', 'limit=0', 'limit=101', 'offset=-1']) {
        expect((await api().get(`/crm/customers?${qs}`).set(as(tOwner))).status).toBe(400);
      }
      expect((await api().get('/crm/customers?segment=none').set(as(tOwner))).status).toBe(200);
    });

    it('only the owner changes data; the owner adds, edits and deletes orders', async () => {
      const body = { amount: 120_000, note: 'tort' };
      expect((await api().post(`/crm/customers/${cust}/orders`).set(as(tStaff)).send(body)).status).toBe(403);
      expect((await api().patch(`/crm/customers/${cust}`).set(as(tStaff)).send({ notes: 'x' })).status).toBe(403);
      const o = await api().post(`/crm/customers/${cust}/orders`).set(as(tOwner)).send(body);
      expect(o.status).toBe(201);
      expect(o.body).toMatchObject({ amount: 120_000, status: 'done' });
      expect((await api().get(`/crm/customers/${cust}`).set(as(tOwner))).body).toMatchObject({ orders: 1, totalSpent: 120_000, segment: 'new' });
      expect((await api().patch(`/crm/orders/${o.body.id}`).set(as(tOther)).send({ amount: 1 })).status).toBe(404);
      expect((await api().patch(`/crm/orders/${o.body.id}`).set(as(tOwner)).send({ amount: 130_000 })).body.amount).toBe(130_000);
      expect((await api().patch(`/crm/orders/${o.body.id}`).set(as(tOwner)).send({})).status).toBe(400);
      expect((await api().delete(`/crm/orders/${o.body.id}`).set(as(tOwner))).status).toBe(204);
    });

    it('rejects bad order bodies', async () => {
      for (const b of [{}, { amount: -5 }, { amount: 1.5 }, { amount: '100' }, { amount: 1, status: 'weird' }, { amount: 1, orderedAt: '2999-01-01' }, { amount: 1, note: 'x'.repeat(501) }]) {
        expect((await api().post(`/crm/customers/${cust}/orders`).set(as(tOwner)).send(b)).status).toBe(400);
      }
    });

    it('converts a lead into an order (owner only) and repeating is harmless', async () => {
      expect((await api().post(`/crm/leads/${lead}/convert`).set(as(tStaff)).send({ amount: 5 })).status).toBe(403);
      const a = await api().post(`/crm/leads/${lead}/convert`).set(as(tOwner)).send({ amount: 200_000 });
      expect(a.status).toBe(200);
      expect(a.body.created).toBe(true);
      const b = await api().post(`/crm/leads/${lead}/convert`).set(as(tOwner)).send({ amount: 200_000 });
      expect(b.body).toMatchObject({ created: false, order: { id: a.body.order.id } });
      expect((await api().get(`/leads/${lead}`).set(as(tOwner))).body.status).toBe('won');
      expect((await api().post(`/crm/leads/${lead}/convert`).set(as(tOther)).send({ amount: 1 })).status).toBe(404);
    });

    it('issues an opt-in link for the owner only, and 404s for another shop\'s customer', async () => {
      const r = await api().post(`/crm/customers/${cust}/optin-link`).set(as(tOwner));
      expect(r.status).toBe(200);
      expect(r.body.url).toMatch(/^https:\/\/t\.me\/shopbot\?start=c_/);
      expect((await api().post(`/crm/customers/${cust}/optin-link`).set(as(tStaff))).status).toBe(403);
      expect((await api().post(`/crm/customers/${cust}/optin-link`).set(as(tOther))).status).toBe(404);
    });

    it('segment summary lists every segment', async () => {
      const s = (await api().get('/crm/segments').set(as(tOwner))).body;
      expect(s.map((x: { key: string }) => x.key)).toEqual(['champions', 'loyal', 'new', 'one_time', 'at_risk', 'lost', 'none']);
    });
  });

  describe('campaigns', () => {
    let id: string;
    it('owner creates a draft, previews the audience and sees it in the list; staff can read only', async () => {
      const c = await api().post('/campaigns').set(as(tOwner)).send({ name: 'Aksiya', text: 'Salom!', audience: 'all' });
      expect(c.status).toBe(201);
      id = c.body.id;
      expect(c.body).toMatchObject({ status: 'draft', audience: 'all', stats: { total: 0 } });
      expect((await api().get('/campaigns/preview?audience=all').set(as(tOwner))).body).toEqual({ audience: 'all', recipients: 1 });
      const l = await api().get('/campaigns').set(as(tStaff));
      expect(l.body.items.map((x: { id: string }) => x.id)).toEqual([id]);
      expect(l.body.limits).toMatchObject({ text: 1000, startsPerDay: 3 });
      expect((await api().post('/campaigns').set(as(tStaff)).send({ name: 'x', text: 'y', audience: 'all' })).status).toBe(403);
      expect((await api().get('/campaigns/preview?audience=all').set(as(tStaff))).status).toBe(403);
      expect((await api().get(`/campaigns/${id}`).set(as(tOther))).status).toBe(404);
      expect((await api().get('/campaigns').set(as(tOther))).body.items).toEqual([]);
    });

    it('validates input', async () => {
      for (const b of [{}, { name: '', text: 'x', audience: 'all' }, { name: 'x', text: '  ', audience: 'all' }, { name: 'x', text: 'y'.repeat(1001), audience: 'all' }, { name: 'x', text: 'y', audience: 'everyone' }]) {
        expect((await api().post('/campaigns').set(as(tOwner)).send(b)).status).toBe(400);
      }
      expect((await api().get('/campaigns/preview?audience=nope').set(as(tOwner))).status).toBe(400);
      expect((await api().get('/campaigns/not-a-uuid').set(as(tOwner))).status).toBe(400);
    });

    it('send queues the audience (owner only), cancel stops it, a draft can be deleted', async () => {
      expect((await api().post(`/campaigns/${id}/send`).set(as(tStaff))).status).toBe(403);
      expect((await api().post(`/campaigns/${id}/send`).set(as(tOther))).status).toBe(404);
      const s = await api().post(`/campaigns/${id}/send`).set(as(tOwner));
      expect(s.status).toBe(200);
      expect(s.body).toMatchObject({ status: 'sending', stats: { total: 1, pending: 1 } });
      expect((await api().delete(`/campaigns/${id}`).set(as(tOwner))).status).toBe(409);
      const c = await api().post(`/campaigns/${id}/cancel`).set(as(tOwner));
      expect(c.body).toMatchObject({ status: 'cancelled', stats: { skipped: 1, pending: 0 } });
      const d = await api().post('/campaigns').set(as(tOwner)).send({ name: 'Q', text: 'W', audience: 'new' });
      expect((await api().delete(`/campaigns/${d.body.id}`).set(as(tOwner))).status).toBe(204);
    });
  });
});

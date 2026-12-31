import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedUser } from './seed';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

run('analytics: product demand', () => {
  let app: INestApplication;
  let owner: Pool;
  let tOwner: string;
  let tStaff: string;
  let tOther: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48), THROTTLE_DISABLED: 'true',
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
      await seedUser(owner, t, 'owner', 'O', 'owner', hash);
      await seedUser(owner, t, 'agent', 'A', 'operator', hash);
    }
    const [A, B] = ids;
    const product = async (t: string, name: string, available = true) =>
      (await q(`insert into products(tenant_id, name, import_key, content_hash, is_available) values ($1,$2,$2,'h',$3) returning id`, [t, name, available]))[0].id as string;
    const praga = await product(A, 'Praga', true);
    const medovik = await product(A, 'Medovik', false);
    const otherShop = await product(B, 'Praga', true);
    const conv = async (t: string, n: number) => {
      const c = (await q(`insert into contacts(tenant_id, channel, external_user_id) values ($1,'telegram',$2) returning id`, [t, `u${n}`]))[0].id;
      const v = (await q(`insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id) values ($1,'telegram',$2,'c',$3) returning id`, [t, `c${n}`, c]))[0].id;
      return { contact: c as string, id: v as string };
    };
    const ev = (t: string, c: { contact: string; id: string }, query: string, p: string | null, avail: boolean | null, ago = '0 days') =>
      owner.query(
        `insert into product_interest_events(tenant_id, conversation_id, contact_id, query, product_id, matched, was_available, created_at)
         values ($1,$2,$3,$4,$5,$6,$7, now() - $8::interval)`,
        [t, c.id, c.contact, query, p, p !== null, avail, ago],
      );
    const c1 = await conv(A, 1), c2 = await conv(A, 2), c3 = await conv(A, 3), c4 = await conv(A, 4);
    // c1 asks about Praga three times (one request), becomes a lead and a paid order.
    for (let i = 0; i < 3; i++) await ev(A, c1, 'praga', praga, true);
    const lead1 = (await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, product_id) values ($1,$2,$3,'Ali','+998901234567',$4) returning id`, [A, c1.id, c1.contact, praga]))[0].id;
    await owner.query(`insert into orders(tenant_id, contact_id, lead_id, amount, status) values ($1,$2,$3,100000,'done')`, [A, c1.contact, lead1]);
    // c2 asks about Praga and Medovik (sold out), gets a lead for Praga that is not ordered.
    await ev(A, c2, 'praga', praga, true);
    await ev(A, c2, 'medovik', medovik, false);
    await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, product_id) values ($1,$2,$3,'Vali','+998901234568',$4)`, [A, c2.id, c2.contact, praga]);
    // c3: medovik only; and two misses of the same thing in different spelling. c4: a miss, 40 days ago.
    await ev(A, c3, 'medovik', medovik, false);
    await ev(A, c3, 'Velosiped', null, null);
    await ev(A, c1, 'velosiped ', null, null);
    await ev(A, c4, 'eski', null, null, '40 days');
    await ev(A, c4, 'praga', praga, true, '40 days');
    const cb = await conv(B, 5);
    await ev(B, cb, 'praga', otherShop, true);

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

  it('needs a login and the owner role', async () => {
    expect((await api().get('/analytics/demand')).status).toBe(401);
    expect((await api().get('/analytics/demand').set(as(tStaff))).status).toBe(403);
  });

  it('validates the period', async () => {
    expect((await api().get('/analytics/demand?days=5').set(as(tOwner))).status).toBe(400);
    expect((await api().get('/analytics/demand?days=abc').set(as(tOwner))).status).toBe(400);
  });

  it('counts distinct conversations, not searches, and builds the funnel', async () => {
    const r = (await api().get('/analytics/demand?days=30').set(as(tOwner))).body;
    expect(r.days).toBe(30);
    expect(r.top.map((p: any) => [p.name, p.asked, p.leads, p.orders])).toEqual([
      ['Medovik', 2, 0, 0], // a tie is ordered by name
      ['Praga', 2, 2, 1],
    ]);
    // c4 is outside the window; c1, c2, c3 asked about a product, c1 and c2 have a lead, c1 an order.
    expect(r.funnel).toEqual({ asked: 3, leads: 2, orders: 1 });
  });

  it('lists what is missing from the catalog, merged by spelling', async () => {
    const r = (await api().get('/analytics/demand?days=30').set(as(tOwner))).body;
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({ asked: 2 });
    expect(r.missing[0].query.toLowerCase().trim()).toBe('velosiped');
  });

  it('lists sold-out products that are still asked for, and respects the period', async () => {
    const r = (await api().get('/analytics/demand?days=30').set(as(tOwner))).body;
    expect(r.soldOut.map((p: any) => [p.name, p.asked])).toEqual([['Medovik', 2]]);
    const long = (await api().get('/analytics/demand?days=90').set(as(tOwner))).body;
    expect(long.missing.map((m: any) => m.query.trim().toLowerCase()).sort()).toEqual(['eski', 'velosiped']);
    expect(long.top.find((p: any) => p.name === 'Praga').asked).toBe(3);
  });

  it('another shop only sees its own events', async () => {
    const r = (await api().get('/analytics/demand?days=30').set(as(tOther))).body;
    expect(r.top.map((p: any) => [p.name, p.asked])).toEqual([['Praga', 1]]);
    expect(r.missing).toEqual([]);
  });
});

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startOfTashkentDay } from '../src/analytics/period';
import { seedUser } from './seed';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';
const H = 3600_000;

run('dashboard summary', () => {
  let app: INestApplication;
  let owner: Pool;
  let tOwner: string;
  let tStaff: string;
  let tOther: string;
  let A: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const get = async (days: number, t = tOwner) => (await api().get(`/analytics/summary?days=${days}`).set(as(t))).body;

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48), THROTTLE_DISABLED: 'true' });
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
    A = ids[0];
    await owner.query(`insert into agent_configs(tenant_id, business_name, working_hours) values ($1,'A','"9-18"')`, [A]);

    const day = startOfTashkentDay().getTime();
    const at = (dayOffset: number, hour: number) => new Date(day + dayOffset * 24 * H + hour * H); // Tashkent wall clock
    const prod = (await q(`insert into products(tenant_id, name, import_key, content_hash) values ($1,'Praga','praga','h') returning id`, [A]))[0].id;
    const conv = async (n: number, channel = 'telegram') => {
      const c = (await q(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,$2,$3,$4) returning id`, [A, channel, `u${n}`, `Mijoz${n}`]))[0].id;
      const v = (await q(`insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text) values ($1,$2,$3,'c',$4,$5,'salom') returning id`, [A, channel, `c${n}`, c, at(0, 10)]))[0].id;
      return { id: v as string, contact: c as string };
    };
    const msg = (c: { id: string }, dir: 'in' | 'out', by: string, when: Date, channel = 'telegram') =>
      owner.query(`insert into messages(tenant_id, conversation_id, channel, direction, sent_by, text, created_at) values ($1,$2,$3,$4,$5,'x',$6)`, [A, c.id, channel, dir, by, when]);

    const c1 = await conv(1); // AI alone, becomes a lead + order, asks at 10:00 today
    await msg(c1, 'in', 'customer', at(0, 10));
    await msg(c1, 'out', 'ai', at(0, 10));
    const lead1 = (await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, product_id, created_at) values ($1,$2,$3,'Ali','+998901234567',$4,$5) returning id`, [A, c1.id, c1.contact, prod, at(0, 11)]))[0].id;
    await owner.query(`insert into orders(tenant_id, contact_id, lead_id, amount, status, ordered_at) values ($1,$2,$3,150000,'done',$4)`, [A, c1.contact, lead1, at(0, 12)]);
    const c2 = await conv(2); // the owner joined from the phone, no lead; writes at 23:00 (after hours)
    await msg(c2, 'in', 'customer', at(0, 23));
    await msg(c2, 'out', 'agent', at(0, 23));
    const c3 = await conv(3); // AI alone, instagram, yesterday 20:00, a lead that is still new
    await msg(c3, 'in', 'customer', at(-1, 20), 'instagram');
    await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, created_at) values ($1,$2,$3,'Vali','+998901234568',$4)`, [A, c3.id, c3.contact, at(-1, 20)]);
    const c4 = await conv(4); // a previous-period chat (10 days ago)
    await msg(c4, 'in', 'customer', at(-10, 10));
    await q(`insert into leads(tenant_id, conversation_id, contact_id, name, phone, created_at) values ($1,$2,$3,'Old','+998901234569',$4)`, [A, c4.id, c4.contact, at(-10, 10)]);
    await owner.query(`insert into product_interest_events(tenant_id, conversation_id, contact_id, query, product_id, matched, was_available, created_at) values ($1,$2,$3,'praga',$4,true,true,$5)`, [A, c1.id, c1.contact, prod, at(0, 10)]);
    await owner.query(`insert into product_interest_events(tenant_id, conversation_id, contact_id, query, matched, created_at) values ($1,$2,$3,'velosiped',false,$4)`, [A, c2.id, c2.contact, at(0, 23)]);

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

  it('needs login and the owner role, and validates the period', async () => {
    expect((await api().get('/analytics/summary')).status).toBe(401);
    expect((await api().get('/analytics/summary').set(as(tStaff))).status).toBe(403);
    expect((await api().get('/analytics/summary?days=90').set(as(tOwner))).status).toBe(400);
  });

  it('today: counts, AI-resolved share, after-hours, orders', async () => {
    const r = await get(1);
    expect(r.leads).toEqual({ count: 1, previous: 1 });
    expect(r.conversations.count).toBe(2); // c1 and c2 wrote today
    expect(r.aiResolved).toEqual({ count: 1, of: 2, percent: 50 });
    expect(r.afterHours).toMatchObject({ configured: true, messages: 1, conversations: 1, hours: '9:00–18:00' });
    expect(r.orders).toMatchObject({ count: 1, revenue: 150000, leadConversionPercent: 100 });
    expect(r.leadRate.ai).toEqual({ chats: 1, leads: 1, percent: 100 });
    expect(r.leadRate.human).toEqual({ chats: 1, leads: 0, percent: 0 });
  });

  it('7 days: compares with the previous period and fills every day', async () => {
    const r = await get(7);
    expect(r.leads).toEqual({ count: 2, previous: 1 });
    expect(r.conversations).toEqual({ count: 3, previous: 1 });
    expect(r.byDay).toHaveLength(7);
    const today = r.byDay.at(-1);
    const yesterday = r.byDay.at(-2);
    expect(today).toMatchObject({ telegram: 2, instagram: 0 });
    expect(yesterday).toMatchObject({ telegram: 0, instagram: 1 });
    expect(r.orders.leadConversionPercent).toBe(50); // 1 of 2 leads
  });

  it('lists top products, missing queries, new leads and recent chats', async () => {
    const r = await get(7);
    expect(r.topProducts.map((p: any) => [p.name, p.asked, p.orders])).toEqual([['Praga', 1, 1]]);
    expect(r.missing).toEqual([{ query: 'velosiped', asked: 1 }]);
    expect(r.newLeads.map((l: any) => l.name)).toEqual(['Ali', 'Vali', 'Old']) // Ali's order was seeded directly, so its lead is still 'new';
    expect(r.recent).toHaveLength(4);
    expect(r.recent[0]).toHaveProperty('mode');
  });

  it('another shop sees nothing of it', async () => {
    const r = await get(30, tOther);
    expect(r.leads.count).toBe(0);
    expect(r.afterHours.configured).toBe(false);
    expect(r.recent).toEqual([]);
    expect(r.topProducts).toEqual([]);
  });
});

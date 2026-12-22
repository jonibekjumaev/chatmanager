import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import IORedis from 'ioredis';
import { Pool } from 'pg';

// Needs a migrated Postgres and a Redis. Telegram is a fake fetch: no real calls.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

run('CRM: customers, orders, RFM segments, opt-in and campaigns', () => {
  let owner: Pool;
  let redis: IORedis;
  let dbs: import('../src/db/db.service').DbService;
  let crm: import('../src/crm/crm.service').CrmService;
  let CampaignsService: typeof import('../src/crm/campaigns.service').CampaignsService;
  let CustomerOptInService: typeof import('../src/crm/optin.service').CustomerOptInService;
  let A: string;
  let B: string;
  let queued: { name: string; data: any; opts: any }[];
  let tg: { method: string; body: any }[];
  let tgFail: ((method: string, body: any) => Response | null) | null;

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const days = (n: number) => new Date(Date.now() - n * 86_400_000);
  const fakeTelegram = (async (url: string, init: RequestInit) => {
    const method = url.split('/').pop()!;
    const body = JSON.parse(init.body as string);
    tg.push({ method, body });
    return tgFail?.(method, body) ?? new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }) as unknown as typeof fetch;
  const campaigns = () => {
    const s = new CampaignsService(dbs, { addBulk: async (jobs: any[]) => void queued.push(...jobs) } as never);
    s.fetchImpl = fakeTelegram;
    return s;
  };
  const optin = () => {
    const s = new CustomerOptInService(dbs, redis);
    s.fetchImpl = fakeTelegram;
    return s;
  };

  /** A customer with `orders` (days ago, amount) of status done. */
  const customer = async (tenant: string, name: string, orders: [number, number][] = [], extra: Record<string, unknown> = {}) => {
    const id = (await q(
      `insert into contacts(tenant_id, channel, external_user_id, name, phone, marketing_opt_in, bot_chat_id)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [tenant, extra.channel ?? 'telegram', `u${Math.random()}`, name, extra.phone ?? null, extra.optIn ?? false, extra.bot ?? null],
    ))[0].id as string;
    for (const [d, amount] of orders) {
      await owner.query(`insert into orders(tenant_id, contact_id, amount, ordered_at) values ($1,$2,$3,$4)`, [tenant, id, amount, days(d)]);
    }
    return id;
  };
  const segmentOf = async (id: string) => (await crm.getCustomer(A, id)).segment;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'x'.repeat(40),
      TELEGRAM_BOT_TOKEN: '1:TESTTOKEN',
      TELEGRAM_BOT_USERNAME: 'shopbot',
    });
    const { DbService } = await import('../src/db/db.service');
    ({ CampaignsService } = await import('../src/crm/campaigns.service'));
    ({ CustomerOptInService } = await import('../src/crm/optin.service'));
    const { CrmService } = await import('../src/crm/crm.service');
    dbs = new DbService();
    crm = new CrmService(dbs);
    owner = new Pool({ connectionString: ownerUrl });
    redis = new IORedis(redisUrl!);
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('Termiz Tort','a') returning id`))[0].id;
    B = (await q(`insert into tenants(name, slug) values ('Boshqa','b') returning id`))[0].id;
  });
  afterAll(async () => {
    await owner.end();
    redis.disconnect();
    await dbs.onModuleDestroy();
  });
  beforeEach(async () => {
    queued = [];
    tg = [];
    tgFail = null;
    await owner.query('truncate campaign_deliveries, campaigns, orders, leads, contacts cascade');
  });

  describe('RFM segments', () => {
    it.each([
      ['no completed order', [], null],
      ['first order 10 days ago', [[10, 100]], 'new'],
      ['first order exactly 30 days ago', [[30, 100]], 'new'],
      ['one order 31 days ago', [[31, 100]], 'one_time'],
      ['one order 180 days ago', [[180, 100]], 'one_time'],
      ['one order 181 days ago', [[181, 100]], 'lost'],
      ['2 orders, last 90 days ago', [[200, 1], [90, 1]], 'loyal'],
      ['2 orders, last 91 days ago', [[200, 1], [91, 1]], 'at_risk'],
      ['2 orders, last 181 days ago', [[300, 1], [181, 1]], 'lost'],
      ['3 orders, last 45 days ago', [[300, 1], [100, 1], [45, 1]], 'champions'],
      ['3 orders, last 46 days ago', [[300, 1], [100, 1], [46, 1]], 'loyal'],
      ['5 orders, last 100 days ago', [[400, 1], [300, 1], [200, 1], [150, 1], [100, 1]], 'at_risk'],
    ] as [string, [number, number][], string | null][])('%s -> %s', async (_n, orders, expected) => {
      expect(await segmentOf(await customer(A, 'X', orders))).toBe(expected);
    });

    it('cancelled and new orders do not count; only done orders make a customer', async () => {
      const id = await customer(A, 'X', [[10, 500]]);
      await owner.query(`insert into orders(tenant_id, contact_id, amount, status, ordered_at) values ($1,$2,999,'cancelled', now()), ($1,$2,777,'new', now())`, [A, id]);
      const c = await crm.getCustomer(A, id);
      expect(c).toMatchObject({ orders: 1, totalSpent: 500, segment: 'new' });
      expect(c.orderList).toHaveLength(3);
    });

    it('summary counts customers and who a campaign can reach, per segment', async () => {
      await customer(A, 'a', [[5, 1]], { optIn: true, bot: '11' });
      await customer(A, 'b', [[6, 1]], { optIn: true }); // consent but no bot chat: unreachable
      await customer(A, 'c', [[400, 1]], { optIn: true, bot: '12' });
      await customer(A, 'd');
      await customer(B, 'other shop', [[5, 1]], { optIn: true, bot: '13' });
      const s = Object.fromEntries((await crm.segmentSummary(A)).map((x) => [x.key, x]));
      expect(s.new).toMatchObject({ customers: 2, reachable: 1 });
      expect(s.lost).toMatchObject({ customers: 1, reachable: 1 });
      expect(s.none).toMatchObject({ customers: 1, reachable: 0 });
      expect(s.champions).toMatchObject({ customers: 0 });
    });
  });

  describe('customers', () => {
    it('lists by last purchase, filters by segment and search, pages, and is isolated per shop', async () => {
      await customer(A, 'Ali Valiyev', [[50, 100]], { phone: '+998901112233' });
      await customer(A, 'Vali', [[5, 300]]);
      await customer(A, 'Hech narsa olmagan');
      await customer(B, 'Ali Boshqa', [[1, 1]]);
      const all = await crm.listCustomers(A, { limit: 10, offset: 0 });
      expect(all.total).toBe(3);
      expect(all.items.map((c) => c.name)).toEqual(['Vali', 'Ali Valiyev', 'Hech narsa olmagan']);
      expect((await crm.listCustomers(A, { segment: 'new', limit: 10, offset: 0 })).items.map((c) => c.name)).toEqual(['Vali']);
      expect((await crm.listCustomers(A, { segment: 'none', limit: 10, offset: 0 })).total).toBe(1);
      expect((await crm.listCustomers(A, { search: 'valiyev', limit: 10, offset: 0 })).items.map((c) => c.name)).toEqual(['Ali Valiyev']);
      expect((await crm.listCustomers(A, { search: '90111', limit: 10, offset: 0 })).total).toBe(1);
      expect((await crm.listCustomers(A, { search: '%', limit: 10, offset: 0 })).total).toBe(0); // wildcards are plain characters
      const p2 = await crm.listCustomers(A, { limit: 2, offset: 2 });
      expect(p2.items).toHaveLength(1);
      expect(p2.total).toBe(3);
    });

    it('updates name, phone (normalised) and notes; rejects a bad phone; other shops get 404', async () => {
      const id = await customer(A, 'Ali');
      const u = await crm.updateCustomer(A, id, { phone: '90 123 45 67', notes: ' VIP ', name: ' Ali V ' });
      expect(u).toMatchObject({ phone: '+998901234567', notes: 'VIP', name: 'Ali V' });
      await expect(crm.updateCustomer(A, id, { phone: '12345' })).rejects.toThrow('Invalid Uzbek phone');
      expect((await crm.updateCustomer(A, id, { phone: '' })).phone).toBeNull();
      await expect(crm.updateCustomer(B, id, { name: 'x' })).rejects.toThrow('not found');
      await expect(crm.getCustomer(B, id)).rejects.toThrow('not found');
    });
  });

  describe('orders and lead conversion', () => {
    it('adds, edits and deletes orders; validates amounts; isolated per shop', async () => {
      const id = await customer(A, 'Ali');
      const o = await crm.addOrder(A, id, { amount: 250_000, note: ' tort ' });
      expect(o).toMatchObject({ amount: 250_000, status: 'done', note: 'tort' });
      expect((await crm.getCustomer(A, id)).segment).toBe('new');
      await crm.updateOrder(A, o.id, { status: 'cancelled' });
      expect((await crm.getCustomer(A, id)).segment).toBeNull();
      for (const bad of [-1, 1.5, 2e12, NaN]) await expect(crm.addOrder(A, id, { amount: bad })).rejects.toThrow(/whole number/);
      await expect(crm.addOrder(B, id, { amount: 1 })).rejects.toThrow('not found');
      await expect(crm.updateOrder(B, o.id, { amount: 5 })).rejects.toThrow('not found');
      await expect(crm.deleteOrder(B, o.id)).rejects.toThrow('not found');
      await crm.deleteOrder(A, o.id);
      expect((await crm.getCustomer(A, id)).orderList).toHaveLength(0);
    });

    it('a lead becomes a done order for its customer and is marked won; repeating returns the same order', async () => {
      const id = await customer(A, 'Ali');
      const lead = (await q(`insert into leads(tenant_id, contact_id, name, phone, note) values ($1,$2,'Ali','+998901234567','tort 2kg') returning id`, [A, id]))[0].id;
      const r = await crm.convertLead(A, lead, { amount: 300_000 });
      expect(r.created).toBe(true);
      expect(r.order).toMatchObject({ amount: 300_000, status: 'done', leadId: lead, note: 'tort 2kg' });
      expect((await q(`select status from leads where id = $1`, [lead]))[0].status).toBe('won');
      expect((await q(`select phone from contacts where id = $1`, [id]))[0].phone).toBe('+998901234567'); // filled from the lead
      const again = await crm.convertLead(A, lead, { amount: 999 });
      expect(again.created).toBe(false);
      expect(again.order.id).toBe(r.order.id);
      expect(Number((await q(`select count(*) from orders`))[0].count)).toBe(1);
      await expect(crm.convertLead(B, lead, { amount: 1 })).rejects.toThrow('not found');
    });

    it('parallel conversions of one lead make one order', async () => {
      const id = await customer(A, 'Ali');
      const lead = (await q(`insert into leads(tenant_id, contact_id, name, phone) values ($1,$2,'Ali','+998901234567') returning id`, [A, id]))[0].id;
      const rs = await Promise.allSettled([1, 2, 3].map(() => crm.convertLead(A, lead, { amount: 5 })));
      expect(rs.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(Number((await q(`select count(*) from orders`))[0].count)).toBe(1);
    });

    it('a hand-made lead without a chat finds the customer by phone or creates one', async () => {
      const known = await customer(A, 'Ali', [], { phone: '+998901234567' });
      const l1 = (await q(`insert into leads(tenant_id, name, phone) values ($1,'Ali','+998901234567') returning id`, [A]))[0].id;
      expect((await crm.convertLead(A, l1, { amount: 1 })).order.contactId).toBe(known);
      const l2 = (await q(`insert into leads(tenant_id, name, phone) values ($1,'Yangi','+998907654321') returning id`, [A]))[0].id;
      const created = (await crm.convertLead(A, l2, { amount: 2 })).order.contactId;
      expect(created).not.toBe(known);
      expect((await q(`select name, channel from contacts where id = $1`, [created]))[0]).toEqual({ name: 'Yangi', channel: 'manual' });
    });
  });

  describe('customer opt-in (Telegram deep link, /stop)', () => {
    const update = (text: string, chatId = 555, type = 'private') => ({ update_id: 1, message: { text, chat: { id: chatId, type } } });
    const tokenOf = (url: string) => url.split('start=c_')[1];

    it('issues a link, and tapping it stores the private chat and consent; the link works once', async () => {
      const id = await customer(A, 'Ali');
      const { url } = await optin().issue(A, id);
      expect(url).toMatch(/^https:\/\/t\.me\/shopbot\?start=c_[\w-]{20,}$/);
      expect(await optin().tryHandle(update(`/start c_${tokenOf(url)}`))).toBe(true);
      const [c] = await q(`select bot_chat_id, marketing_opt_in, marketing_opt_in_at from contacts where id = $1`, [id]);
      expect(c).toMatchObject({ bot_chat_id: '555', marketing_opt_in: true });
      expect(c.marketing_opt_in_at).toBeTruthy();
      expect(tg.at(-1)!.body.text).toContain('Termiz Tort');
      expect(tg.at(-1)!.body.text).toContain('/stop');
      // second tap: expired message, nothing changes
      await optin().tryHandle(update(`/start c_${tokenOf(url)}`, 999));
      expect(tg.at(-1)!.body.text).toContain('eskirgan');
      expect((await q(`select bot_chat_id from contacts where id = $1`, [id]))[0].bot_chat_id).toBe('555');
    });

    it('/stop withdraws consent everywhere that chat was subscribed; a stranger\'s /stop changes nothing', async () => {
      const a = await customer(A, 'Ali', [], { optIn: true, bot: '777' });
      const b = await customer(B, 'Ali in B', [], { optIn: true, bot: '777' });
      const other = await customer(A, 'Other', [], { optIn: true, bot: '888' });
      expect(await optin().tryHandle(update('/stop', 777))).toBe(true);
      const rows = await q(`select id, marketing_opt_in from contacts where id = any($1)`, [[a, b, other]]);
      expect(Object.fromEntries(rows.map((r) => [r.id, r.marketing_opt_in]))).toEqual({ [a]: false, [b]: false, [other]: true });
      expect(tg.at(-1)!.body.text).toContain('bekor qilindi');
      await optin().tryHandle(update('/stop', 12345));
      expect(tg.at(-1)!.body.text).toContain('obuna emassiz');
      expect(await optin().tryHandle(update('/stop@shopbot', 888))).toBe(true);
    });

    it('ignores other messages, group chats and forged tokens; other-channel customers get no link', async () => {
      expect(await optin().tryHandle(update('salom'))).toBe(false);
      expect(await optin().tryHandle(update('/start'))).toBe(false);
      expect(await optin().tryHandle(update('/stop', 1, 'group'))).toBe(false);
      expect(await optin().tryHandle({ business_message: {} })).toBe(false);
      expect(await optin().tryHandle(update(`/start c_${'x'.repeat(24)}`))).toBe(true); // well-formed but unknown: told it expired
      expect(tg.at(-1)!.body.text).toContain('eskirgan');
      const ig = await customer(A, 'IG', [], { channel: 'instagram' });
      await expect(optin().issue(A, ig)).rejects.toThrow(/only reach Telegram/);
      await expect(optin().issue(B, ig)).rejects.toThrow('not found');
    });
  });

  describe('campaigns', () => {
    const reachable = (name: string, orders: [number, number][], bot: string) => customer(A, name, orders, { optIn: true, bot });
    const make = (audience = 'all', text = 'Yangi tortlar bor!') => campaigns().create(A, '00000000-0000-0000-0000-000000000001', { name: 'Aksiya', text, audience: audience as never });
    const counts = async (id: string) => Object.fromEntries((await q(`select status, count(*)::int n from campaign_deliveries where campaign_id = $1 group by status`, [id])).map((r) => [r.status, r.n]));

    it('preview counts only customers who agreed AND are linked to the bot, per audience', async () => {
      await reachable('a', [[5, 1]], '1');
      await reachable('b', [[400, 1]], '2');
      await customer(A, 'no consent', [[5, 1]], { bot: '3' });
      await customer(A, 'no bot', [[5, 1]], { optIn: true });
      await customer(A, 'instagram', [[5, 1]], { optIn: true, bot: '4', channel: 'instagram' });
      await reachable('c', [], '5');
      const svc = campaigns();
      expect((await svc.preview(A, 'all')).recipients).toBe(3);
      expect((await svc.preview(A, 'new')).recipients).toBe(1);
      expect((await svc.preview(A, 'lost')).recipients).toBe(1);
      expect((await svc.preview(A, 'none')).recipients).toBe(1);
      expect((await svc.preview(B, 'all')).recipients).toBe(0);
    });

    it('start snapshots the audience, queues one job per customer and is safe to repeat', async () => {
      const [x, y] = [await reachable('a', [[5, 1]], '1'), await reachable('b', [[6, 1]], '2')];
      await reachable('lost one', [[400, 1]], '3');
      const c = await make('new');
      const s = await campaigns().start(A, c.id);
      expect(s.status).toBe('sending');
      expect(s.stats).toMatchObject({ total: 2, pending: 2 });
      expect(queued.map((j) => j.opts.jobId).sort()).toEqual(
        (await q(`select id from campaign_deliveries`)).map((r) => `cd-${r.id}`).sort(),
      );
      expect((await q(`select contact_id from campaign_deliveries`)).map((r) => r.contact_id).sort()).toEqual([x, y].sort());
      queued = [];
      await campaigns().start(A, c.id); // e.g. Redis was down the first time: re-queues, creates nothing new
      expect(queued).toHaveLength(2);
      expect(Number((await q(`select count(*) from campaign_deliveries`))[0].count)).toBe(2);
    });

    it('refuses an empty audience, a second running campaign, and more than 3 starts a day', async () => {
      const empty = await make('champions');
      await expect(campaigns().start(A, empty.id)).rejects.toThrow(/agreed to messages/);
      await reachable('a', [[5, 1]], '1');
      const first = await make();
      await campaigns().start(A, first.id);
      const second = await make();
      await expect(campaigns().start(A, second.id)).rejects.toThrow(/still sending/);
      await campaigns().cancel(A, first.id);
      await campaigns().start(A, second.id);
      await campaigns().cancel(A, second.id);
      const third = await make();
      await campaigns().start(A, third.id);
      await campaigns().cancel(A, third.id);
      await expect(campaigns().start(A, (await make()).id)).rejects.toThrow(/At most 3 campaigns per day/);
    });

    it('two parallel starts of the same campaign create one set of deliveries', async () => {
      await reachable('a', [[5, 1]], '1');
      const c = await make();
      await Promise.allSettled([campaigns().start(A, c.id), campaigns().start(A, c.id)]);
      expect(Number((await q(`select count(*) from campaign_deliveries`))[0].count)).toBe(1);
    });

    it('delivers with the shop name and the /stop hint, marks sent and closes the campaign after the last one', async () => {
      await reachable('a', [[5, 1]], '101');
      await reachable('b', [[5, 1]], '102');
      const c = await make('all', 'Chegirma 10%');
      await campaigns().start(A, c.id);
      const jobs = queued.map((j) => j.data);
      expect(await campaigns().deliver(jobs[0])).toBe('sent');
      expect((await campaigns().get(A, c.id)).status).toBe('sending');
      expect(await campaigns().deliver(jobs[1])).toBe('sent');
      const done = await campaigns().get(A, c.id);
      expect(done).toMatchObject({ status: 'done', stats: { sent: 2, pending: 0 } });
      expect(done.finishedAt).toBeTruthy();
      const m = tg.filter((t) => t.method === 'sendMessage');
      expect(m.map((x) => x.body.chat_id).sort()).toEqual([101, 102]);
      expect(m[0].body.text).toBe('Termiz Tort\n\nChegirma 10%\n\nObunani bekor qilish: /stop');
      // a duplicate job after it was settled does nothing
      expect(await campaigns().deliver(jobs[0])).toBe('skipped');
      expect(tg.filter((t) => t.method === 'sendMessage')).toHaveLength(2);
    });

    it('re-checks consent at send time: a customer who sent /stop meanwhile is skipped', async () => {
      const id = await reachable('a', [[5, 1]], '101');
      const c = await make();
      await campaigns().start(A, c.id);
      await owner.query(`update contacts set marketing_opt_in = false where id = $1`, [id]);
      expect(await campaigns().deliver(queued[0].data)).toBe('skipped');
      expect(tg).toHaveLength(0);
      expect((await campaigns().get(A, c.id)).status).toBe('done');
    });

    it('cancel skips what is pending and later jobs send nothing', async () => {
      await reachable('a', [[5, 1]], '101');
      await reachable('b', [[5, 1]], '102');
      const c = await make();
      await campaigns().start(A, c.id);
      await campaigns().deliver(queued[0].data);
      const r = await campaigns().cancel(A, c.id);
      expect(r).toMatchObject({ status: 'cancelled', stats: { sent: 1, skipped: 1, pending: 0 } });
      expect(await campaigns().deliver(queued[1].data)).toBe('skipped');
      expect(tg.filter((t) => t.method === 'sendMessage')).toHaveLength(1);
      await expect(campaigns().cancel(A, c.id)).rejects.toThrow(/cancelled/);
    });

    it('a customer who blocked the bot (403) is marked failed and opted out; a rate limit is retried', async () => {
      const id = await reachable('a', [[5, 1]], '101');
      await reachable('b', [[5, 1]], '102');
      const c = await make();
      await campaigns().start(A, c.id);
      tgFail = (_m, b) => (b.chat_id === 101 ? new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }), { status: 403 }) : null);
      const first = queued.find((j) => j.data.deliveryId)!;
      const results: string[] = [];
      for (const j of queued) results.push(await campaigns().deliver(j.data));
      expect(results.sort()).toEqual(['failed', 'sent']);
      expect((await q(`select marketing_opt_in from contacts where id = $1`, [id]))[0].marketing_opt_in).toBe(false);
      expect(await counts(c.id)).toEqual({ failed: 1, sent: 1 });
      void first;

      // 429: throws so the queue retries with backoff; the delivery stays pending
      await reachable('c', [[5, 1]], '103');
      await owner.query(`update campaigns set status = 'done'`);
      const c2 = await make();
      await campaigns().start(A, c2.id);
      tgFail = () => new Response(JSON.stringify({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 3 } }), { status: 429 });
      await expect(campaigns().deliver(queued.at(-1)!.data)).rejects.toThrow(/429/);
      expect((await counts(c2.id)).pending).toBe(2); // b and c; the blocked customer is no longer in the audience
      await campaigns().giveUp(queued.at(-1)!.data, new Error('Telegram sendMessage failed (429): Too Many Requests'));
      expect(await counts(c2.id)).toEqual({ failed: 1, pending: 1 });
      expect((await campaigns().get(A, c2.id)).status).toBe('sending'); // one delivery is still open
    });

    it('only a draft can be deleted; other shops cannot see or touch campaigns', async () => {
      await reachable('a', [[5, 1]], '1');
      const c = await make();
      await expect(campaigns().get(B, c.id)).rejects.toThrow('not found');
      await expect(campaigns().start(B, c.id)).rejects.toThrow('not found');
      await expect(campaigns().cancel(B, c.id)).rejects.toThrow('not found');
      expect((await campaigns().list(B)).items).toEqual([]);
      await campaigns().start(A, c.id);
      await expect(campaigns().remove(A, c.id)).rejects.toThrow(/draft/);
      const d = await make();
      await campaigns().remove(A, d.id);
      expect((await campaigns().list(A)).items.map((x) => x.id)).toEqual([c.id]);
    });
  });
});

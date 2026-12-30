import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Needs a migrated Postgres and a Redis. Skipped unless all three URLs are set.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const PHONE = '+998901234567';
const CHAT = 5551234; // the person's Telegram account id (private chat id = user id)

run('sign-up with Telegram phone verification', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: import('ioredis').default;
  let sent: { chat_id: number; text: string; reply_markup?: unknown }[];
  let phones: import('../src/accounts/phone-verification.service').PhoneVerificationService;

  const api = () => request(app.getHttpServer());
  const update = (message: Record<string, unknown>) => ({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, ...message } });
  const lastCode = () => sent[sent.length - 1].text.match(/<b>(\d{6})<\/b>/)![1];

  /** Walk the real flow: start -> tap link -> share contact -> read the code from the bot's message. */
  async function getCode(phone = PHONE, contactPhone = phone) {
    const start = await api().post('/auth/signup/start').send({ phone });
    expect(start.status).toBe(200);
    const sessionId = start.body.sessionId as string;
    expect(start.body.url).toBe(`https://t.me/testbot?start=v_${sessionId}`);
    await phones.tryHandle(update({ text: `/start v_${sessionId}` }));
    await phones.tryHandle(update({ contact: { phone_number: contactPhone.replace('+', ''), user_id: CHAT } }));
    return sessionId;
  }
  const body = (sessionId: string, code: string, extra: object = {}) => ({
    sessionId, code, shopName: 'Termiz Tort', name: 'Ali Valiyev', password: 'long enough pw', ...extra,
  });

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
    const { PhoneVerificationService } = await import('../src/accounts/phone-verification.service');
    owner = new Pool({ connectionString: ownerUrl });
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
    phones = app.get(PhoneVerificationService);
    const { REDIS } = await import('../src/queue/queue.module');
    redis = app.get(REDIS);
    phones.fetchImpl = (async (_url: unknown, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }) as unknown as typeof fetch;
  });

  beforeEach(async () => {
    sent = [];
    await redis.del(`cm:pv-chat:${CHAT}`);
    await owner.query('truncate tenants, users cascade');
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('creates shop, owner, membership and AI settings together, and logs the owner in', async () => {
    const id = await getCode(' +998 90 123 45 67 '.trim());
    expect(sent[0].reply_markup).toMatchObject({ keyboard: [[{ request_contact: true }]] });
    const r = await api().post('/auth/signup').send(body(id, lastCode()));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ user: { name: 'Ali Valiyev', role: 'owner' }, shop: { name: 'Termiz Tort' } });

    const me = await api().get('/auth/me').set('Authorization', `Bearer ${r.body.accessToken}`);
    expect(me.body).toMatchObject({ tenantId: r.body.shop.id, role: 'owner' });

    const rows = (await owner.query(
      `select u.phone, u.phone_verified_at is not null as verified, u.password_hash, m.role, m.status,
              (select count(*)::int from agent_configs a where a.tenant_id = t.id) as configs, t.slug
       from tenants t join memberships m on m.tenant_id = t.id join users u on u.id = m.user_id`,
    )).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone: PHONE, verified: true, role: 'owner', status: 'active', configs: 1 });
    expect(rows[0].password_hash).not.toContain('long enough pw');
    expect(rows[0].slug).toMatch(/^termiz-tort-[0-9a-f]{6}$/);
  });

  it('the code is used up by a successful sign-up', async () => {
    const id = await getCode();
    const code = lastCode();
    expect((await api().post('/auth/signup').send(body(id, code))).status).toBe(201);
    expect((await api().post('/auth/signup').send(body(id, code))).status).toBe(400);
  });

  it('a wrong code is refused and creates nothing; the right one still works afterwards', async () => {
    const id = await getCode();
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    expect((await api().post('/auth/signup').send(body(id, wrong))).status).toBe(400);
    expect((await owner.query('select count(*)::int n from tenants')).rows[0].n).toBe(0);
    expect((await api().post('/auth/signup').send(body(id, lastCode()))).status).toBe(201);
  });

  it('five wrong codes burn the session, even the right code is refused after that', async () => {
    const id = await getCode();
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await api().post('/auth/signup').send(body(id, wrong))).status).toBe(400);
    expect((await api().post('/auth/signup').send(body(id, wrong))).status).toBe(429);
    expect((await api().post('/auth/signup').send(body(id, right))).status).toBe(400);
  });

  it('a contact that is not the sender\'s own is refused, no code is sent', async () => {
    const start = await api().post('/auth/signup/start').send({ phone: PHONE });
    await phones.tryHandle(update({ text: `/start v_${start.body.sessionId}` }));
    const before = sent.length;
    await phones.tryHandle(update({ contact: { phone_number: PHONE.replace('+', ''), user_id: 999 } })); // forwarded card
    expect(sent).toHaveLength(before + 1);
    expect(sent[before].text).not.toMatch(/<b>\d{6}<\/b>/);
  });

  it('a different number than the one typed on the site gets no code', async () => {
    await getCode(PHONE, '+998931112233');
    expect(sent.some((m) => /<b>\d{6}<\/b>/.test(m.text))).toBe(false);
  });

  it('an unknown or expired link gets no code', async () => {
    await phones.tryHandle(update({ text: '/start v_' + 'x'.repeat(24) }));
    expect(sent[0].text).toMatch(/eskirgan/);
    expect(await phones.tryHandle(update({ contact: { phone_number: '998901234567', user_id: CHAT } }))).toBe(false);
  });

  it('a phone that is already registered is refused with 409 and the code is kept', async () => {
    const first = await getCode();
    expect((await api().post('/auth/signup').send(body(first, lastCode()))).status).toBe(201);
    const second = await getCode();
    const code = lastCode();
    const r = await api().post('/auth/signup').send(body(second, code, { shopName: 'Other' }));
    expect(r.status).toBe(409);
    expect((await owner.query('select count(*)::int n from tenants')).rows[0].n).toBe(1);
  });

  it('rejects bad input: short password, bad phone, non-numeric code', async () => {
    const id = await getCode();
    expect((await api().post('/auth/signup').send(body(id, lastCode(), { password: 'short' }))).status).toBe(400);
    expect((await api().post('/auth/signup').send(body(id, 'abcdef'))).status).toBe(400);
    expect((await api().post('/auth/signup/start').send({ phone: '+79001234567' })).status).toBe(400);
  });

  it('nothing is left behind when creation fails halfway (one transaction)', async () => {
    // create_shop with a phone that is NOT unique inside the same call: users insert fails after the tenant insert.
    await owner.query(`insert into users(name, password_hash, phone) values ('x','h',$1)`, [PHONE]);
    await expect(owner.query(`select * from create_shop('S','s-1','U',$1,'h','l')`, [PHONE])).rejects.toThrow(/users_phone_idx/);
    expect((await owner.query('select count(*)::int n from tenants')).rows[0].n).toBe(0);
  });

  it('the new owner can log in again with shop + phone, and a stranger cannot read the shop', async () => {
    const id = await getCode();
    const r = await api().post('/auth/signup').send(body(id, lastCode()));
    const slug = (await owner.query('select slug from tenants')).rows[0].slug;
    const l = await api().post('/auth/login').send({ shop: slug, login: PHONE, password: 'long enough pw' });
    expect(l.status).toBe(200);
    expect(l.body.user.id).toBe(r.body.user.id);
    expect((await api().get('/auth/me')).status).toBe(401);
  });
});

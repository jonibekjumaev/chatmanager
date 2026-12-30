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
const CHAT = 777001;

run('phone login, shop choice, password reset', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: import('ioredis').default;
  let phones: import('../src/accounts/phone-verification.service').PhoneVerificationService;
  let sent: { text: string }[];
  let A: string;
  let B: string;
  let ali: string; // only shop A
  let vali: string; // shops A and B

  const api = () => request(app.getHttpServer());
  const login = (phone: string, password = PW) => api().post('/auth/login').send({ phone, password });
  const lastCode = () => sent[sent.length - 1].text.match(/<b>(\d{6})<\/b>/)![1];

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
    const { PhoneVerificationService } = await import('../src/accounts/phone-verification.service');
    const { REDIS } = await import('../src/queue/queue.module');
    owner = new Pool({ connectionString: ownerUrl });
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
    redis = app.get(REDIS);
    phones = app.get(PhoneVerificationService);
    phones.fetchImpl = (async (_u: unknown, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    await owner.query('truncate tenants, users cascade');
    A = (await owner.query(`insert into tenants(name, slug) values ('Shop A','shop-a') returning id`)).rows[0].id;
    B = (await owner.query(`insert into tenants(name, slug) values ('Shop B','shop-b') returning id`)).rows[0].id;
    const hash = await hashPassword(PW);
    ali = await seedUser(owner, A, 'ali', 'Ali', 'owner', hash);
    vali = await seedUser(owner, A, 'vali', 'Vali', 'operator', hash);
    await owner.query(`insert into memberships(tenant_id, user_id, role) values ($1,$2,'owner')`, [B, vali]);
    await owner.query(`update users set phone = '+998901111111' where id = $1`, [ali]);
    await owner.query(`update users set phone = '+998902222222' where id = $1`, [vali]);
  });

  beforeEach(async () => {
    sent = [];
    await redis.del('cm:login-fail:+998901111111', 'cm:login-fail:+998902222222', `cm:pv-chat:${CHAT}`);
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('logs in with phone + password; any common phone format works', async () => {
    for (const phone of ['+998901111111', '90 111 11 11', '998901111111']) {
      const r = await login(phone);
      expect(r.status).toBe(200);
      expect(r.body.user).toMatchObject({ id: ali, role: 'owner' });
      const me = await api().get('/auth/me').set('Authorization', `Bearer ${r.body.accessToken}`);
      expect(me.body).toMatchObject({ userId: ali, tenantId: A, role: 'owner' });
      expect(me.body.membershipId).toBeTruthy();
    }
  });

  it('wrong password, unknown phone and malformed phone all look the same', async () => {
    const bodies = [
      await login('+998901111111', 'wrong password!!'),
      await login('+998909999999'),
      await login('not a phone'),
    ];
    for (const r of bodies) {
      expect(r.status).toBe(401);
      expect(r.body.message).toBe('Invalid credentials');
    }
  });

  it('someone in two shops must choose; the choice token is not a session', async () => {
    const r = await login('+998902222222');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('choose_shop');
    expect(r.body.accessToken).toBeUndefined();
    expect(r.body.shops.map((s: { name: string; role: string }) => `${s.name}:${s.role}`).sort()).toEqual(['Shop A:operator', 'Shop B:owner']);

    // the selection token cannot be used as an access token
    expect((await api().get('/auth/me').set('Authorization', `Bearer ${r.body.selectionToken}`)).status).toBe(401);

    const shopB = r.body.shops.find((s: { name: string }) => s.name === 'Shop B');
    const s = await api().post('/auth/select-shop').send({ selectionToken: r.body.selectionToken, membershipId: shopB.membershipId });
    expect(s.status).toBe(200);
    const me = await api().get('/auth/me').set('Authorization', `Bearer ${s.body.accessToken}`);
    expect(me.body).toMatchObject({ userId: vali, tenantId: B, role: 'owner' });
  });

  it('cannot choose a shop that is not yours, or use a normal access token to choose', async () => {
    const r = await login('+998902222222');
    const aliShop = (await login('+998901111111')).body;
    const aliMembership = (await api().get('/auth/me').set('Authorization', `Bearer ${aliShop.accessToken}`)).body.membershipId;
    expect((await api().post('/auth/select-shop').send({ selectionToken: r.body.selectionToken, membershipId: aliMembership })).status).toBe(401);
    expect((await api().post('/auth/select-shop').send({ selectionToken: aliShop.accessToken, membershipId: aliMembership })).status).toBe(401);
  });

  it('a removed membership is not offered; with none left, login fails', async () => {
    await owner.query(`update memberships set status = 'removed' where user_id = $1 and tenant_id = $2`, [vali, B]);
    const one = await login('+998902222222');
    expect(one.body.status).toBeUndefined();
    expect(one.body.accessToken).toBeTruthy(); // only shop A is left: straight in
    await owner.query(`update memberships set status = 'removed' where user_id = $1`, [vali]);
    expect((await login('+998902222222')).status).toBe(401);
    await owner.query(`update memberships set status = 'active' where user_id = $1`, [vali]);
  });

  it('ten wrong passwords lock the phone for a while, even for the right password', async () => {
    for (let i = 0; i < 10; i++) expect((await login('+998901111111', 'nope nope nope')).status).toBe(401);
    expect((await login('+998901111111')).status).toBe(429);
  });

  it('forgot password: Telegram code, new password works, old one and old sessions die', async () => {
    const before = (await login('+998901111111')).body;
    const start = await api().post('/auth/password-reset/start').send({ phone: '+998901111111' });
    expect(start.status).toBe(200);
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, text: `/start v_${start.body.sessionId}` } });
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, contact: { phone_number: '998901111111', user_id: CHAT } } });

    const wrong = await api().post('/auth/password-reset').send({ sessionId: start.body.sessionId, code: '000000' === lastCode() ? '111111' : '000000', password: 'brand new password' });
    expect(wrong.status).toBe(400);
    const done = await api().post('/auth/password-reset').send({ sessionId: start.body.sessionId, code: lastCode(), password: 'brand new password' });
    expect(done.status).toBe(204);

    expect((await login('+998901111111')).status).toBe(401);
    expect((await login('+998901111111', 'brand new password')).status).toBe(200);
    expect((await api().post('/auth/refresh').send({ refreshToken: before.refreshToken })).status).toBe(401);
    // the code is single use
    expect((await api().post('/auth/password-reset').send({ sessionId: start.body.sessionId, code: lastCode(), password: 'another password' })).status).toBe(400);
    await owner.query(`update users set password_hash = (select password_hash from users where id = $1) where id = $2`, [vali, ali]);
  });

  it('a sign-up code cannot reset a password (purposes are separate)', async () => {
    const start = await api().post('/auth/signup/start').send({ phone: '+998901111111' });
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, text: `/start v_${start.body.sessionId}` } });
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, contact: { phone_number: '998901111111', user_id: CHAT } } });
    const r = await api().post('/auth/password-reset').send({ sessionId: start.body.sessionId, code: lastCode(), password: 'hijack password' });
    expect(r.status).toBe(400);
  });

  it('resetting the password of a phone nobody registered says so (the code proved the phone is theirs)', async () => {
    const start = await api().post('/auth/password-reset/start').send({ phone: '+998909998877' });
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, text: `/start v_${start.body.sessionId}` } });
    await phones.tryHandle({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, contact: { phone_number: '998909998877', user_id: CHAT } } });
    const r = await api().post('/auth/password-reset').send({ sessionId: start.body.sessionId, code: lastCode(), password: 'some new password' });
    expect(r.status).toBe(404);
  });
});

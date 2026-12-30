import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { io as connect, Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedUser } from './seed';

// Needs a migrated Postgres and a Redis. Skipped unless all three URLs are set.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const PW = 'correct horse battery';
const CHAT = 880001;

run('team: roles, invitations, removal', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: import('ioredis').default;
  let phones: import('../src/accounts/phone-verification.service').PhoneVerificationService;
  let sent: { text: string }[];
  let url: string;
  let A: string;
  let B: string;
  let ownerA: string;
  let ownerB: string;
  let conv: string;
  const sockets: Socket[] = [];

  const api = () => request(app.getHttpServer());
  const login = async (phone: string) => (await api().post('/auth/login').send({ phone, password: PW })).body;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const lastCode = () => sent[sent.length - 1].text.match(/<b>(\d{6})<\/b>/)![1];
  const tg = (message: Record<string, unknown>) => ({ message: { chat: { id: CHAT, type: 'private' }, from: { id: CHAT }, ...message } });

  /** invite -> phone link -> contact -> code: everything an invited person does before the form. */
  async function verifyForInvite(token: string, phone: string) {
    const start = await api().post('/auth/invite/start').send({ token, phone });
    expect(start.status).toBe(200);
    await phones.tryHandle(tg({ text: `/start v_${start.body.sessionId}` }));
    await phones.tryHandle(tg({ contact: { phone_number: phone.replace('+', ''), user_id: CHAT } }));
    return { sessionId: start.body.sessionId as string, code: lastCode() };
  }
  const invite = async (token: string, role = 'operator') =>
    (await api().post('/team/invitations').set(bearer(token)).send({ role })).body;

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
    await app.listen(0);
    url = (await app.getUrl()).replace('[::1]', 'localhost');
    redis = app.get(REDIS);
    phones = app.get(PhoneVerificationService);
    phones.fetchImpl = (async (_u: unknown, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    await owner.query('truncate tenants, users cascade');
    A = (await owner.query(`insert into tenants(name, slug) values ('Shop A','shop-a') returning id`)).rows[0].id;
    B = (await owner.query(`insert into tenants(name, slug) values ('Shop B','shop-b') returning id`)).rows[0].id;
    await owner.query(`insert into agent_configs(tenant_id, business_name) values ($1,'Shop A')`, [A]);
    const hash = await hashPassword(PW);
    ownerA = await seedUser(owner, A, 'oa', 'Owner A', 'owner', hash);
    ownerB = await seedUser(owner, B, 'ob', 'Owner B', 'owner', hash);
    await owner.query(`update users set phone = '+998901000001' where id = $1`, [ownerA]);
    await owner.query(`update users set phone = '+998901000002' where id = $1`, [ownerB]);
    const c = (await owner.query(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram','1','Ali') returning id`, [A])).rows[0].id;
    conv = (await owner.query(
      `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text)
       values ($1,'telegram','1','bc',$2, now(), 'hi') returning id`, [A, c])).rows[0].id;
  });

  beforeEach(async () => {
    sent = [];
    await redis.del(`cm:pv-chat:${CHAT}`);
  });

  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await app?.close();
    await owner?.end();
  });

  /** A fresh operator in shop A through the real invite flow. */
  async function newOperator(phone: string, name: string) {
    const o = await login('+998901000001');
    const inv = await invite(o.accessToken);
    const { sessionId, code } = await verifyForInvite(inv.token, phone);
    const r = await api().post('/auth/invite/accept').send({ token: inv.token, sessionId, code, name, password: PW });
    expect(r.status).toBe(201);
    const me = (await api().get('/auth/me').set(bearer(r.body.accessToken))).body;
    return { ...r.body, membershipId: me.membershipId as string, owner: o };
  }

  describe('roles', () => {
    it('operator cannot reach settings, the team or write catalog/CRM; owner can', async () => {
      const op = await newOperator('+998901000011', 'Vali');
      const o = (await login('+998901000001')).accessToken;
      const as = (t: string) => ({
        get: (p: string) => api().get(p).set(bearer(t)),
        put: (p: string, b: object) => api().put(p).set(bearer(t)).send(b),
        post: (p: string, b: object = {}) => api().post(p).set(bearer(t)).send(b),
      });
      const operator = as(op.accessToken);
      const boss = as(o);
      for (const path of ['/team/members', '/team/invitations', '/agent-config', '/agent-config/usage', '/notify-settings', '/notify-settings/history', '/knowledge']) {
        expect((await operator.get(path)).status, `operator GET ${path}`).toBe(403);
        expect((await boss.get(path)).status, `owner GET ${path}`).toBe(200);
      }
      expect((await operator.post('/team/invitations', { role: 'owner' })).status).toBe(403);
      expect((await operator.put('/agent-config', { rules: 'x' })).status).toBe(403);
      expect((await operator.post('/knowledge', { title: 't', body: 'b' })).status).toBe(403);
      expect((await operator.post('/products', { name: 'x', price: 1 })).status).toBe(403);
      // what an operator is for
      for (const path of ['/conversations', '/leads', '/crm/customers', '/products']) {
        expect((await operator.get(path)).status, `operator GET ${path}`).toBe(200);
      }
    });
  });

  describe('invitations', () => {
    it('are stored as a hash, expire in 48 hours, and the link carries the raw token', async () => {
      const o = await login('+998901000001');
      const inv = await invite(o.accessToken, 'operator');
      expect(inv.url).toBe(`http://localhost:3001/invite/${inv.token}`);
      const row = (await owner.query(`select token_hash, expires_at, created_by_user_id from invitations where id = $1`, [inv.id])).rows[0];
      expect(row.token_hash).toBe(createHash('sha256').update(inv.token).digest('hex'));
      expect(row.token_hash).not.toContain(inv.token);
      expect(row.created_by_user_id).toBe(ownerA);
      const hours = (new Date(row.expires_at).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(47.9);
      expect(hours).toBeLessThanOrEqual(48);
      expect((await api().get(`/auth/invite/${inv.token}`)).body).toMatchObject({ shopName: 'Shop A', role: 'operator' });
    });

    it('a new person joins as operator: phone proven by Telegram, session at once, link is single-use', async () => {
      const o = await login('+998901000001');
      const inv = await invite(o.accessToken);
      const { sessionId, code } = await verifyForInvite(inv.token, '+998901000021');
      const r = await api().post('/auth/invite/accept').send({ token: inv.token, sessionId, code, name: 'Sardor', password: PW });
      expect(r.status).toBe(201);
      expect(r.body.user).toMatchObject({ name: 'Sardor', role: 'operator' });
      const me = await api().get('/auth/me').set(bearer(r.body.accessToken));
      expect(me.body).toMatchObject({ tenantId: A, role: 'operator' });
      expect((await api().post('/auth/login').send({ phone: '+998901000021', password: PW })).status).toBe(200);
      // single use
      expect((await api().get(`/auth/invite/${inv.token}`)).status).toBe(410);
      const again = await verifyForInvite((await invite(o.accessToken)).token, '+998901000022');
      expect(again.code).toBeTruthy();
      const reuse = await api().post('/auth/invite/accept').send({ token: inv.token, sessionId, code, name: 'Sardor', password: PW });
      expect([400, 410]).toContain(reuse.status);
    });

    it('two people opening the same link at once: exactly one gets in', async () => {
      const o = await login('+998901000001');
      const inv = await invite(o.accessToken);
      const one = await verifyForInvite(inv.token, '+998901000031');
      const two = await verifyForInvite(inv.token, '+998901000032');
      const rs = await Promise.all([
        api().post('/auth/invite/accept').send({ token: inv.token, ...one, name: 'One', password: PW }),
        api().post('/auth/invite/accept').send({ token: inv.token, ...two, name: 'Two', password: PW }),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 410]);
    });

    it('expired, revoked and made-up links are refused (410) and nobody is created', async () => {
      const o = await login('+998901000001');
      const expired = await invite(o.accessToken);
      await owner.query(`update invitations set expires_at = now() - interval '1 minute' where id = $1`, [expired.id]);
      const revoked = await invite(o.accessToken);
      expect((await api().delete(`/team/invitations/${revoked.id}`).set(bearer(o.accessToken))).status).toBe(204);
      for (const token of [expired.token, revoked.token, 'x'.repeat(43)]) {
        expect((await api().get(`/auth/invite/${token}`)).status).toBe(410);
        expect((await api().post('/auth/invite/start').send({ token, phone: '+998901000041' })).status).toBe(410);
      }
      expect((await owner.query(`select count(*)::int n from users where phone = '+998901000041'`)).rows[0].n).toBe(0);
    });

    it('a link that expires between the phone check and the form is refused', async () => {
      const o = await login('+998901000001');
      const inv = await invite(o.accessToken);
      const v = await verifyForInvite(inv.token, '+998901000051');
      await owner.query(`update invitations set expires_at = now() - interval '1 second' where id = $1`, [inv.id]);
      expect((await api().post('/auth/invite/accept').send({ token: inv.token, ...v, name: 'Late', password: PW })).status).toBe(410);
      expect((await owner.query(`select count(*)::int n from users where phone = '+998901000051'`)).rows[0].n).toBe(0);
    });

    it('someone with an account elsewhere joins with their own password; already a member -> 409 and the link stays usable', async () => {
      const ob = await login('+998901000002');
      const inv = await invite((await login('+998901000001')).accessToken, 'owner');
      const v = await verifyForInvite(inv.token, '+998901000002');
      // no name or password needed: they have an account
      const r = await api().post('/auth/invite/accept').send({ token: inv.token, ...v });
      expect(r.status).toBe(201);
      expect(r.body.user.role).toBe('owner');
      expect((await api().post('/auth/login').send({ phone: '+998901000002', password: PW })).body.status).toBe('choose_shop');
      expect(ob.accessToken).toBeTruthy();

      const again = await invite((await login('+998901000001')).accessToken);
      const v2 = await verifyForInvite(again.token, '+998901000002');
      expect((await api().post('/auth/invite/accept').send({ token: again.token, ...v2 })).status).toBe(409);
      expect((await api().get(`/auth/invite/${again.token}`)).status).toBe(200);
      await owner.query(`delete from memberships where tenant_id = $1 and user_id = $2`, [A, ownerB]);
    });

    it('a new person must give a name and password; a sign-up code is not an invite code', async () => {
      const o = await login('+998901000001');
      const inv = await invite(o.accessToken);
      const v = await verifyForInvite(inv.token, '+998901000061');
      expect((await api().post('/auth/invite/accept').send({ token: inv.token, ...v })).status).toBe(400);
      // sign-up session cannot accept an invite
      const su = await api().post('/auth/signup/start').send({ phone: '+998901000062' });
      await phones.tryHandle(tg({ text: `/start v_${su.body.sessionId}` }));
      await phones.tryHandle(tg({ contact: { phone_number: '998901000062', user_id: CHAT } }));
      expect((await api().post('/auth/invite/accept').send({ token: inv.token, sessionId: su.body.sessionId, code: lastCode(), name: 'X Y', password: PW })).status).toBe(400);
    });

    it('the list shows only pending ones of this shop; another shop cannot revoke them', async () => {
      const oa = await login('+998901000001');
      const ob = await login('+998901000002');
      const mine = await invite(oa.accessToken);
      const list = (await api().get('/team/invitations').set(bearer(oa.accessToken))).body;
      expect(list.map((i: { id: string }) => i.id)).toContain(mine.id);
      expect(JSON.stringify(list)).not.toContain(mine.token);
      expect((await api().get('/team/invitations').set(bearer(ob.accessToken))).body.map((i: { id: string }) => i.id)).not.toContain(mine.id);
      expect((await api().delete(`/team/invitations/${mine.id}`).set(bearer(ob.accessToken))).status).toBe(404);
      expect((await api().get(`/auth/invite/${mine.token}`)).status).toBe(200);
    });
  });

  describe('removing staff', () => {
    it('their refresh token and access token stop working at once, and they cannot log in to that shop', async () => {
      const op = await newOperator('+998901000071', 'Gone Soon');
      const o = op.owner;
      expect((await api().get('/conversations').set(bearer(op.accessToken))).status).toBe(200);
      const del = await api().delete(`/team/members/${op.membershipId}`).set(bearer(o.accessToken));
      expect(del.status).toBe(204);
      expect((await api().get('/conversations').set(bearer(op.accessToken))).status).toBe(401);
      expect((await api().get('/auth/me').set(bearer(op.accessToken))).status).toBe(401);
      expect((await api().post('/auth/refresh').send({ refreshToken: op.refreshToken })).status).toBe(401);
      expect((await api().post('/auth/login').send({ phone: '+998901000071', password: PW })).status).toBe(401);
      const members = (await api().get('/team/members').set(bearer(o.accessToken))).body;
      expect(members.find((m: { id: string }) => m.id === op.membershipId)).toMatchObject({ status: 'removed', name: 'Gone Soon' });
      // removing twice
      expect((await api().delete(`/team/members/${op.membershipId}`).set(bearer(o.accessToken))).status).toBe(404);
    });

    it('their open dashboard socket is closed', async () => {
      const op = await newOperator('+998901000072', 'Socket Sam');
      const s = connect(url, { auth: { token: op.accessToken }, transports: ['websocket'], reconnection: false });
      sockets.push(s);
      await new Promise((res, rej) => { s.on('connect', () => res(null)); s.on('connect_error', rej); });
      const closed = new Promise<string>((res) => s.on('disconnect', res));
      await api().delete(`/team/members/${op.membershipId}`).set(bearer(op.owner.accessToken));
      expect(await closed).toBe('io server disconnect');
    });

    it('one shop cannot remove another shop\'s people', async () => {
      const ob = await login('+998901000002');
      const op = await newOperator('+998901000073', 'Stays');
      expect((await api().delete(`/team/members/${op.membershipId}`).set(bearer(ob.accessToken))).status).toBe(404);
      expect((await api().get('/auth/me').set(bearer(op.accessToken))).status).toBe(200);
      expect((await api().get('/team/members').set(bearer(ob.accessToken))).body.some((m: { id: string }) => m.id === op.membershipId)).toBe(false);
    });

    it('the last owner cannot be removed; with two owners one can go; two removing each other at once leaves one', async () => {
      const oa = await login('+998901000001');
      const meA = (await api().get('/auth/me').set(bearer(oa.accessToken))).body.membershipId;
      expect((await api().delete(`/team/members/${meA}`).set(bearer(oa.accessToken)))).toMatchObject({ status: 409 });

      const inv = await invite(oa.accessToken, 'owner');
      const v = await verifyForInvite(inv.token, '+998901000081');
      const second = await api().post('/auth/invite/accept').send({ token: inv.token, ...v, name: 'Second Owner', password: PW });
      const meSecond = (await api().get('/auth/me').set(bearer(second.body.accessToken))).body.membershipId;
      const rs = await Promise.all([
        api().delete(`/team/members/${meSecond}`).set(bearer(oa.accessToken)),
        api().delete(`/team/members/${meA}`).set(bearer(second.body.accessToken)),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([204, 409]);
      const active = (await owner.query(`select count(*)::int n from memberships where tenant_id = $1 and role = 'owner' and status = 'active'`, [A])).rows[0].n;
      expect(active).toBe(1);
    });

    it('a removed person who is invited again can work again (new tokens are not caught by the old removal)', async () => {
      const op = await newOperator('+998901000091', 'Back Again');
      const oa = await login('+998901000001');
      await api().delete(`/team/members/${op.membershipId}`).set(bearer(oa.accessToken));
      const inv = await invite(oa.accessToken);
      const v = await verifyForInvite(inv.token, '+998901000091');
      const r = await api().post('/auth/invite/accept').send({ token: inv.token, ...v });
      expect(r.status).toBe(201);
      await new Promise((res) => setTimeout(res, 1100)); // whole-second token times
      const l = await api().post('/auth/login').send({ phone: '+998901000091', password: PW });
      expect(l.status).toBe(200);
      expect((await api().get('/conversations').set(bearer(l.body.accessToken))).status).toBe(200);
    });
  });

  describe('who answered', () => {
    it('a dashboard reply stores and shows the staff member\'s name', async () => {
      const op = await newOperator('+998901000101', 'Nodira');
      const sentMsg = await api().post(`/conversations/${conv}/messages`).set(bearer(op.accessToken)).set('Idempotency-Key', 'key-nodira-1').send({ text: 'Salom!' });
      expect(sentMsg.status).toBe(201);
      expect(sentMsg.body).toMatchObject({ sentBy: 'agent', sentByName: 'Nodira' });
      const list = (await api().get(`/conversations/${conv}/messages`).set(bearer(op.accessToken))).body;
      expect(list.items.find((m: { text: string }) => m.text === 'Salom!').sentByName).toBe('Nodira');
      // the name is kept even after the person is removed
      await api().delete(`/team/members/${op.membershipId}`).set(bearer(op.owner.accessToken));
      const owner1 = await login('+998901000001');
      const after = (await api().get(`/conversations/${conv}/messages`).set(bearer(owner1.accessToken))).body;
      expect(after.items.find((m: { text: string }) => m.text === 'Salom!').sentByName).toBe('Nodira');
    });
  });
});

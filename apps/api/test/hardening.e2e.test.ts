import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Needs a migrated Postgres and a Redis. Skipped unless all three URLs are set.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const PASSWORD = 'correct horse battery';

run('hardening: refresh tokens, idempotency, proxy, usage', () => {
  let app: INestApplication;
  let owner: Pool;
  let A: string;
  let conv: string;

  const api = () => request(app.getHttpServer());
  const login = (ip?: string) => {
    const r = api().post('/auth/login');
    if (ip) r.set('X-Forwarded-For', ip);
    return r.send({ shop: 'shop-a', login: 'owner', password: PASSWORD });
  };
  const refresh = (refreshToken: string) => api().post('/auth/refresh').send({ refreshToken });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      DASHBOARD_ORIGIN: 'http://localhost:3001',
      TRUST_PROXY_HOPS: '1',
      AI_MONTHLY_TOKEN_LIMIT: '5000',
    });
    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/auth/password');

    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await owner.query(`insert into tenants(name, slug) values ('shop-a','shop-a') returning id`)).rows[0].id;
    await owner.query(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [A, await hashPassword(PASSWORD)]);
    const c = (await owner.query(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram','1','Ali') returning id`, [A])).rows[0].id;
    conv = (await owner.query(
      `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text)
       values ($1,'telegram','1','bc',$2, now(), 'hi') returning id`, [A, c])).rows[0].id;

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('refresh tokens', () => {
    it('login returns a short access token and an opaque refresh token stored only as a hash', async () => {
      const r = await login('10.1.0.1');
      expect(r.status).toBe(200);
      expect(r.body.expiresIn).toBe(900);
      expect(r.body.refreshToken).toMatch(/^[\w-]{40,}$/);
      const rows = (await owner.query(`select token_hash from refresh_tokens where token_hash = $1`, [r.body.refreshToken])).rows;
      expect(rows).toHaveLength(0); // the raw token is never stored
    });

    it('rotates: the new pair works, the old token is rejected', async () => {
      const first = (await login('10.1.0.2')).body;
      const second = await refresh(first.refreshToken);
      expect(second.status).toBe(200);
      expect(second.body.refreshToken).not.toBe(first.refreshToken);
      const me = await api().get('/auth/me').set('Authorization', `Bearer ${second.body.accessToken}`);
      expect(me.body).toMatchObject({ tenantId: A, role: 'owner' });
      await sleep(10_100); // past the double-submit grace window
      expect((await refresh(first.refreshToken)).status).toBe(401);
    }, 20_000);

    it('reuse of a rotated token (theft) revokes the whole family', async () => {
      const first = (await login('10.1.0.3')).body;
      const second = (await refresh(first.refreshToken)).body;
      await owner.query(`update refresh_tokens set revoked_at = now() - interval '1 minute' where revoked_at is not null`);
      expect((await refresh(first.refreshToken)).status).toBe(401); // the copy
      expect((await refresh(second.refreshToken)).status).toBe(401); // the honest user too: log in again
    });

    it('a quick second use (double submit) is refused but does not end the session', async () => {
      const first = (await login('10.1.0.4')).body;
      const second = (await refresh(first.refreshToken)).body;
      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(second.refreshToken)).status).toBe(200);
    });

    it('two parallel refreshes with the same token: exactly one wins', async () => {
      const first = (await login('10.1.0.5')).body;
      const rs = await Promise.all([refresh(first.refreshToken), refresh(first.refreshToken), refresh(first.refreshToken)]);
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 401)).toHaveLength(2);
    });

    it('rejects garbage, expired and logged-out tokens; logout is idempotent', async () => {
      expect((await refresh('x'.repeat(43))).status).toBe(401);
      expect((await api().post('/auth/refresh').send({ refreshToken: 'short' })).status).toBe(400);
      const t = (await login('10.1.0.6')).body;
      await owner.query(`update refresh_tokens set expires_at = now() - interval '1 second' where token_hash is not null and user_id is not null and revoked_at is null and id in (select id from refresh_tokens order by created_at desc limit 1)`);
      expect((await refresh(t.refreshToken)).status).toBe(401);

      const u = (await login('10.1.0.7')).body;
      expect((await api().post('/auth/logout').send({ refreshToken: u.refreshToken })).status).toBe(204);
      expect((await api().post('/auth/logout').send({ refreshToken: u.refreshToken })).status).toBe(204);
      expect((await api().post('/auth/logout').send({ refreshToken: 'y'.repeat(43) })).status).toBe(204);
      expect((await refresh(u.refreshToken)).status).toBe(401);
    });
  });

  describe('trust proxy', () => {
    it('rate-limits each client IP behind the proxy separately, not the proxy as one', async () => {
      // 10 failed logins per minute per client. With trust proxy the limit follows X-Forwarded-For.
      const bad = (ip: string) =>
        api().post('/auth/login').set('X-Forwarded-For', ip).send({ shop: 'shop-a', login: 'owner', password: 'wrong-wrong' });
      let last = 0;
      for (let i = 0; i < 11; i++) last = (await bad('203.0.113.9')).status;
      expect(last).toBe(429);
      expect((await bad('203.0.113.10')).status).toBe(401); // another client is not blocked
    });
  });

  describe('Idempotency-Key on send', () => {
    let token: string;
    const send = (text: string, key?: string) => {
      const r = api().post(`/conversations/${conv}/messages`).set('Authorization', `Bearer ${token}`);
      if (key) r.set('Idempotency-Key', key);
      return r.send({ text });
    };
    const count = async () => Number((await owner.query(`select count(*) from messages where sent_by='agent'`)).rows[0].count);

    beforeAll(async () => {
      token = (await login('10.1.0.8')).body.accessToken;
    });

    it('a retry with the same key returns the same message and sends nothing twice', async () => {
      const a = await send('Salom', 'key-0001-abcd');
      const b = await send('Salom', 'key-0001-abcd');
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(b.body.id).toBe(a.body.id);
      expect(await count()).toBe(1);
    });

    it('parallel retries create one message', async () => {
      const rs = await Promise.all([1, 2, 3, 4].map(() => send('Parallel', 'key-0002-abcd')));
      expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
      expect(await count()).toBe(2);
    });

    it('different keys, or no key, create separate messages', async () => {
      await send('Salom', 'key-0003-abcd');
      await send('Salom');
      await send('Salom');
      expect(await count()).toBe(5);
    });

    it('rejects a malformed key', async () => {
      expect((await send('x', 'short')).status).toBe(400);
      expect((await send('x', 'has spaces in it!')).status).toBe(400);
    });
  });

  describe('GET /agent-config/usage', () => {
    it('reports this month\'s tokens against the limit (server default, then shop override)', async () => {
      const token = (await login('10.1.0.9')).body.accessToken;
      await owner.query(
        `insert into messages(tenant_id, conversation_id, channel, direction, sent_by, status, text, usage)
         values ($1,$2,'telegram','out','ai','sent','a','{"inputTokens":700,"outputTokens":50}')`, [A, conv]);
      const get = () => api().get('/agent-config/usage').set('Authorization', `Bearer ${token}`);
      const r = await get();
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ used: 750, limit: 5000 });
      expect(r.body.month).toMatch(/^\d{4}-\d{2}$/);
      await owner.query(`update tenants set monthly_token_limit = 0 where id = $1`, [A]);
      expect((await get()).body.limit).toBe(0);
    });
  });
});

import { seedUser } from './seed';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { io as connect, Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Needs a migrated Postgres and a Redis. Skipped unless all three URLs are set.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

const PASSWORD = 'correct horse battery';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

run('inbox API and realtime', () => {
  let app: INestApplication;
  let owner: Pool;
  let url: string;
  let jwt: JwtService;
  let tokenA: string;
  let tokenB: string;
  let A: string;
  let B: string;
  let convA: string;
  let convB: string;
  const sockets: Socket[] = [];

  const api = () => request(app.getHttpServer());
  const login = (shop: string, login = 'owner', password = PASSWORD) =>
    api().post('/auth/login').send({ shop, login, password });
  const sock = (token?: string) => {
    const s = connect(url, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    return s;
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      REDIS_URL: redisUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'j'.repeat(48),
      DASHBOARD_ORIGIN: 'http://localhost:3001',
    });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');

    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    const mk = async (slug: string) => {
      const t = (await owner.query(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug])).rows[0].id;
      await seedUser(owner, t, 'owner', 'Owner', 'owner', hash);
      await seedUser(owner, t, 'agent', 'Agent', 'operator', hash);
      const c = (await owner.query(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram','1','Ali') returning id`, [t])).rows[0].id;
      const conv = (await owner.query(
        `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text, unread_count)
         values ($1,'telegram','1','bc',$2, now(), 'hi', 3) returning id`, [t, c])).rows[0].id;
      await owner.query(
        `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text)
         select $1,$2,'telegram', g::text, 'in','customer','received','m'||g from generate_series(1,75) g`, [t, conv]);
      return { t, conv };
    };
    ({ t: A, conv: convA } = await mk('shop-a'));
    ({ t: B, conv: convB } = await mk('shop-b'));

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.listen(0);
    url = (await app.getUrl()).replace('[::1]', 'localhost');
    jwt = app.get(JwtService);
    tokenA = (await login('shop-a')).body.accessToken;
    tokenB = (await login('shop-b')).body.accessToken;
  });

  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await app?.close();
    await owner?.end();
  });

  describe('auth', () => {
    it('logs in and returns a token', async () => {
      const r = await login('shop-a');
      expect(r.status).toBe(200);
      expect(r.body.accessToken).toBeTruthy();
    });
    it('gives the same 401 for wrong password, unknown user and unknown shop', async () => {
      const bad = [await login('shop-a', 'owner', 'nope-nope-nope'), await login('shop-a', 'ghost'), await login('ghost-shop')];
      for (const r of bad) {
        expect(r.status).toBe(401);
        expect(r.body.message).toBe('Invalid credentials');
      }
    });
    it('validates the login body', async () => {
      expect((await api().post('/auth/login').send({ shop: 'x' })).status).toBe(400);
    });
    it('rejects missing, forged and expired tokens', async () => {
      expect((await api().get('/conversations')).status).toBe(401);
      const forged = new JwtService({ secret: 'z'.repeat(48) }).sign({ tid: A, role: 'owner' }, { subject: 'u' });
      expect((await api().get('/conversations').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
      const expired = jwt.sign({ tid: A, role: 'owner' }, { subject: 'u', expiresIn: -10 });
      expect((await api().get('/conversations').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
    });
  });

  describe('tenant isolation over HTTP', () => {
    const get = (path: string, token: string) => api().get(path).set('Authorization', `Bearer ${token}`);
    it('lists only own conversations', async () => {
      const r = await get('/conversations', tokenA);
      expect(r.body.items.map((c: { id: string }) => c.id)).toEqual([convA]);
    });
    it('returns 404 for another shop\'s conversation (read, send, mode, read-receipt)', async () => {
      const h = { Authorization: `Bearer ${tokenA}` };
      expect((await get(`/conversations/${convB}/messages`, tokenA)).status).toBe(404);
      expect((await api().post(`/conversations/${convB}/messages`).set(h).send({ text: 'hi' })).status).toBe(404);
      expect((await api().patch(`/conversations/${convB}/mode`).set(h).send({ mode: 'paused' })).status).toBe(404);
      expect((await api().post(`/conversations/${convB}/read`).set(h)).status).toBe(404);
    });
    it('cannot be tricked by a tenant id in the body or query', async () => {
      const r = await api().post(`/conversations/${convA}/messages`).set('Authorization', `Bearer ${tokenB}`).send({ text: 'x', tenantId: A });
      expect(r.status).toBe(404);
    });
    it('never exposes raw payloads or tenant ids', async () => {
      const r = await get(`/conversations/${convA}/messages?limit=1`, tokenA);
      expect(Object.keys(r.body.items[0])).not.toContain('raw');
      expect(Object.keys(r.body.items[0])).not.toContain('tenantId');
    });
  });

  describe('pagination and gap fill', () => {
    const get = (q: string) => api().get(`/conversations/${convA}/messages${q}`).set('Authorization', `Bearer ${tokenA}`);
    it('returns the latest page in chronological order', async () => {
      const r = await get('?limit=30');
      expect(r.body.items).toHaveLength(30);
      expect(r.body.hasMore).toBe(true);
      const seqs = r.body.items.map((m: { seq: number }) => m.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(r.body.items.at(-1).text).toBe('m75');
    });
    it('walks back with before= without gaps or duplicates', async () => {
      const seen: number[] = [];
      let before: number | undefined;
      for (let i = 0; i < 10; i++) {
        const r = await get(`?limit=30${before ? `&before=${before}` : ''}`);
        const items = r.body.items as { seq: number }[];
        seen.unshift(...items.map((m) => m.seq));
        before = items[0].seq;
        if (!r.body.hasMore) break;
      }
      expect(seen).toHaveLength(75);
      expect(new Set(seen).size).toBe(75);
    });
    it('fills the gap with after= (oldest first)', async () => {
      const all = (await get('?limit=100')).body.items as { seq: number }[];
      const cut = all[69].seq;
      const r = await get(`?after=${cut}&limit=100`);
      expect(r.body.items.map((m: { seq: number }) => m.seq)).toEqual(all.slice(70).map((m) => m.seq));
      expect(r.body.hasMore).toBe(false);
    });
    it('rejects bad input', async () => {
      expect((await get('?before=5&after=2')).status).toBe(400);
      expect((await get('?limit=1000')).status).toBe(400);
      expect((await get('?before=abc')).status).toBe(400);
      expect((await api().get('/conversations/not-a-uuid/messages').set('Authorization', `Bearer ${tokenA}`)).status).toBe(400);
      expect((await api().get('/conversations?cursor=garbage').set('Authorization', `Bearer ${tokenA}`)).status).toBe(400);
    });
  });

  describe('conversation list keyset pagination', () => {
    it('pages through all conversations once, newest first', async () => {
      const t = A;
      const c = (await owner.query(`select id from contacts where tenant_id=$1`, [t])).rows[0].id;
      // 5 more conversations, two of them with the exact same timestamp (tie-break by id).
      for (let i = 0; i < 5; i++) {
        await owner.query(
          `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text)
           values ($1,'telegram',$2,'bc',$3, '2030-01-01T00:00:00Z'::timestamptz + ($4 || ' minutes')::interval, 'x')`,
          [t, `extra${i}`, c, String(i < 2 ? 0 : i)],
        );
      }
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const r: request.Response = await api().get(`/conversations?limit=2${cursor ? `&cursor=${cursor}` : ''}`).set('Authorization', `Bearer ${tokenA}`);
        ids.push(...r.body.items.map((x: { id: string }) => x.id));
        cursor = r.body.nextCursor;
      } while (cursor);
      expect(ids).toHaveLength(6);
      expect(new Set(ids).size).toBe(6);
    });
  });

  describe('sending and modes', () => {
    const h = () => ({ Authorization: `Bearer ${tokenA}` });
    it('saves the reply as pending, switches to human mode and clears unread', async () => {
      const r = await api().post(`/conversations/${convA}/messages`).set(h()).send({ text: '  Salom!  ' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ text: 'Salom!', status: 'pending', sentBy: 'agent', direction: 'out' });
      const conv = (await owner.query(`select mode, unread_count, last_message_text from conversations where id=$1`, [convA])).rows[0];
      expect(conv).toEqual({ mode: 'human', unread_count: 0, last_message_text: 'Salom!' });
    });
    it('rejects empty and oversized replies', async () => {
      expect((await api().post(`/conversations/${convA}/messages`).set(h()).send({ text: '   ' })).status).toBe(400);
      expect((await api().post(`/conversations/${convA}/messages`).set(h()).send({ text: 'x'.repeat(4001) })).status).toBe(400);
    });
    it('changes mode and rejects unknown modes', async () => {
      expect((await api().patch(`/conversations/${convA}/mode`).set(h()).send({ mode: 'ai' })).body.mode).toBe('ai');
      expect((await api().patch(`/conversations/${convA}/mode`).set(h()).send({ mode: 'robot' })).status).toBe(400);
    });
  });

  describe('outbound delivery', () => {
    it('sends via the channel, marks sent and publishes message:updated; retries are idempotent', async () => {
      const { OutboundService } = await import('../src/outbound/outbound.service');
      const { DbService } = await import('../src/db/db.service');
      const { EventsService } = await import('../src/events/events.service');
      const sent: unknown[] = [];
      const svc = new OutboundService(app.get(DbService), app.get(EventsService), {
        telegram: { send: async (t) => (sent.push(t), { externalMessageId: '777' }) },
      });
      const msg = (await api().post(`/conversations/${convA}/messages`).set('Authorization', `Bearer ${tokenA}`).send({ text: 'deliver me' })).body;
      expect(await svc.deliver({ tenantId: A, messageId: msg.id })).toBe('sent');
      expect(await svc.deliver({ tenantId: A, messageId: msg.id })).toBe('skipped');
      expect(sent).toEqual([expect.objectContaining({ connectionId: 'bc', externalChatId: '1', text: 'deliver me', sentBy: 'agent', tenantId: A })]);
      const row = (await owner.query(`select status, external_message_id from messages where id=$1`, [msg.id])).rows[0];
      expect(row).toEqual({ status: 'sent', external_message_id: '777' });
    });
    it('marks a message failed after the last retry', async () => {
      const { OutboundService } = await import('../src/outbound/outbound.service');
      const { DbService } = await import('../src/db/db.service');
      const { EventsService } = await import('../src/events/events.service');
      const svc = new OutboundService(app.get(DbService), app.get(EventsService), {});
      const msg = (await api().post(`/conversations/${convA}/messages`).set('Authorization', `Bearer ${tokenA}`).send({ text: 'doomed' })).body;
      await expect(svc.deliver({ tenantId: A, messageId: msg.id })).rejects.toThrow(/no sender/);
      await svc.markFailed({ tenantId: A, messageId: msg.id });
      expect((await owner.query(`select status from messages where id=$1`, [msg.id])).rows[0].status).toBe('failed');
    });
  });

  describe('agent config', () => {
    const body = { businessName: 'Termiz Tort', rules: ['Delivery in Termiz'], handoffConditions: ['Discount request'], workingHours: '09-20', script: 'Be brief.', forbidden: ['No discounts'] };
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    it('is 404 until configured, then versions every change', async () => {
      expect((await api().get('/agent-config').set(as(tokenA))).status).toBe(404);
      const v1 = await api().put('/agent-config').set(as(tokenA)).send(body);
      expect(v1.status).toBe(200);
      expect(v1.body).toMatchObject({ businessName: 'Termiz Tort', version: 1, languages: ['uz', 'ru'] });
      const v2 = await api().put('/agent-config').set(as(tokenA)).send({ ...body, tone: 'friendly' });
      expect(v2.body).toMatchObject({ version: 2, tone: 'friendly' });
      expect((await api().get('/agent-config').set(as(tokenA))).body.version).toBe(2);
    });
    it('is per shop', async () => {
      expect((await api().get('/agent-config').set(as(tokenB))).status).toBe(404);
    });
    it('only the owner may change it', async () => {
      const agentToken = (await login('shop-a', 'agent')).body.accessToken;
      expect((await api().put('/agent-config').set(as(agentToken)).send(body)).status).toBe(403);
      expect((await api().get('/agent-config').set(as(agentToken))).status).toBe(403); // settings are the owner's, reading too
    });
    it('validates input', async () => {
      const bad = [
        { ...body, script: 'x'.repeat(6001) },
        { ...body, forbidden: Array(31).fill('x') },
        { ...body, languages: ['en'] },
        { ...body, businessName: '' },
        { ...body, rules: Array(31).fill('r') },
      ];
      for (const b of bad) expect((await api().put('/agent-config').set(as(tokenA)).send(b)).status).toBe(400);
    });
  });

  describe('Socket.IO', () => {
    const waitConnect = (s: Socket) =>
      new Promise<string>((res) => {
        s.on('connect', () => res('connected'));
        s.on('connect_error', (e) => res(e.message));
      });

    it('rejects a connection without a valid token', async () => {
      expect(await waitConnect(sock())).toBe('unauthorized');
      expect(await waitConnect(sock('garbage'))).toBe('unauthorized');
    });

    it('delivers events to the same shop only', async () => {
      const a = sock(tokenA);
      const b = sock(tokenB);
      expect(await waitConnect(a)).toBe('connected');
      expect(await waitConnect(b)).toBe('connected');
      const gotA: unknown[] = [];
      const gotB: unknown[] = [];
      a.on('conversation:updated', (d) => gotA.push(d));
      a.on('message:new', (d) => gotA.push(d));
      b.on('conversation:updated', (d) => gotB.push(d));
      b.on('message:new', (d) => gotB.push(d));

      await api().post(`/conversations/${convA}/messages`).set('Authorization', `Bearer ${tokenA}`).send({ text: 'live' });
      await sleep(400);
      expect(gotA).toHaveLength(2); // message:new + conversation:updated
      expect(gotB).toHaveLength(0);
    });

    it('disconnects when the token expires', async () => {
      const short = jwt.sign({ tid: A, mid: 'm', role: 'owner' }, { subject: 'u', expiresIn: 1 });
      const s = sock(short);
      expect(await waitConnect(s)).toBe('connected');
      const reason = await new Promise<string>((res) => s.on('disconnect', res));
      expect(reason).toBe('io server disconnect');
    });
  });
});

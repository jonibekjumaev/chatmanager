import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';

// Needs a migrated database (TEST_OWNER_URL, TEST_APP_URL). Fakes for events and queues.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

run('knowledge base and auto-return', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let svc: import('../src/knowledge/knowledge.service').KnowledgeService;
  let AutoReturnService: typeof import('../src/agent/auto-return.service').AutoReturnService;
  let A: string;
  let B: string;
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'x'.repeat(40),
      AI_ENABLED: 'true',
      AI_DEBOUNCE_MS: '0',
    });
    const { DbService } = await import('../src/db/db.service');
    const { KnowledgeService } = await import('../src/knowledge/knowledge.service');
    ({ AutoReturnService } = await import('../src/agent/auto-return.service'));
    dbs = new DbService();
    svc = new KnowledgeService(dbs);
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    B = (await q(`insert into tenants(name, slug) values ('B','b') returning id`))[0].id;
  });
  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });

  describe('KnowledgeService', () => {
    beforeEach(() => owner.query('truncate knowledge_items'));

    it('creates, lists (newest first), updates and deletes', async () => {
      const a = await svc.create(A, { title: 'Yetkazib berish', content: 'Termiz bo‘ylab 20 000 so‘m.' });
      const b = await svc.create(A, { title: 'To‘lov', content: 'Naqd yoki karta.' });
      expect((await svc.list(A)).map((i) => i.id)).toEqual([b.id, a.id]);
      const u = await svc.update(A, a.id, { title: 'Yetkazib berish', content: 'Bepul, 200 000 dan yuqori.' });
      expect(u.content).toBe('Bepul, 200 000 dan yuqori.');
      expect((await svc.list(A))[0].id).toBe(a.id); // edited = most recent
      await svc.remove(A, a.id);
      expect(await svc.list(A)).toHaveLength(1);
      await expect(svc.remove(A, a.id)).rejects.toThrow('not found');
      await expect(svc.update(A, a.id, { title: 'x', content: 'y' })).rejects.toThrow('not found');
    });

    it('search ranks title hits above content hits and returns at most 3', async () => {
      await svc.create(A, { title: 'Ish vaqti', content: 'Har kuni 9:00-21:00. Yetkazib berish ham shu vaqtda.' });
      await svc.create(A, { title: 'Yetkazib berish', content: 'Termiz bo‘ylab.' });
      await svc.create(A, { title: 'Qaytarish', content: 'Tort qaytarilmaydi.' });
      await svc.create(A, { title: 'Manzil', content: 'Yetkazib berishdan tashqari do‘konga ham kelishingiz mumkin.' });
      const hits = await svc.search(A, 'yetkazib berish narxi');
      expect(hits).toHaveLength(3);
      expect(hits[0].title).toBe('Yetkazib berish');
      expect(hits.map((h) => h.title)).not.toContain('Qaytarish');
    });

    it('returns nothing for an empty or too short query, and LIKE wildcards are plain characters', async () => {
      await svc.create(A, { title: 'Chegirma 50%', content: 'Faqat bugun.' });
      await svc.create(A, { title: 'Boshqa', content: 'Matn' });
      expect(await svc.search(A, '')).toEqual([]);
      expect(await svc.search(A, 'a')).toEqual([]);
      expect(await svc.search(A, '%%')).toEqual([]); // no letters/digits: no keywords
      expect(await svc.search(A, 'chegirma 50%')).toHaveLength(1);
      expect(await svc.search(A, '_ _ _')).toEqual([]);
    });

    it('is isolated per shop (RLS) for list, search, update and delete', async () => {
      const a = await svc.create(A, { title: 'Sir', content: 'Faqat A.' });
      await svc.create(B, { title: 'Sir', content: 'Faqat B.' });
      expect((await svc.search(A, 'sir')).map((i) => i.content)).toEqual(['Faqat A.']);
      expect((await svc.search(B, 'sir')).map((i) => i.content)).toEqual(['Faqat B.']);
      await expect(svc.update(B, a.id, { title: 'x', content: 'y' })).rejects.toThrow('not found');
      await expect(svc.remove(B, a.id)).rejects.toThrow('not found');
      expect(await svc.list(A)).toHaveLength(1);
    });

    it('allows 100 entries per shop, also under parallel creates', async () => {
      await Promise.all(Array.from({ length: 100 }, (_, i) => svc.create(A, { title: `t${i}`, content: 'c' })));
      expect(await svc.list(A)).toHaveLength(100);
      const extra = await Promise.allSettled([svc.create(A, { title: 'x', content: 'c' }), svc.create(A, { title: 'y', content: 'c' })]);
      expect(extra.every((r) => r.status === 'rejected')).toBe(true);
      expect(Number((await q(`select count(*) from knowledge_items where tenant_id = $1`, [A]))[0].count)).toBe(100);
    }, 30_000);
  });

  describe('AutoReturnService', () => {
    let published: { name: string; data: any }[];
    let ai: { data: any; opts: any }[];
    const sweeper = () =>
      new AutoReturnService(
        dbs,
        { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never,
        { add: async (_n: string, data: unknown, opts: unknown) => void ai.push({ data, opts } as never) } as never,
      );
    const conv = async (tenant: string, mode: string, minutesAgo: number, lastDirection: 'in' | 'out' | null = 'in') => {
      const c = (await q(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram',$2,'Ali') returning id`, [tenant, `u${Math.random()}`]))[0].id;
      const id = (await q(
        `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, mode, handoff_reason, handoff_at, last_message_at)
         values ($1,'telegram',$2,'bc',$3,$4, 'complaint', now(), now() - ($5 || ' minutes')::interval) returning id`,
        [tenant, `c${Math.random()}`, c, mode, String(minutesAgo)]))[0].id as string;
      let seq: number | null = null;
      if (lastDirection) {
        seq = Number((await q(
          `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text)
           values ($1,$2,'telegram',$3,$4,$5,'received','salom') returning seq`,
          [tenant, id, `m${Math.random()}`, lastDirection, lastDirection === 'in' ? 'customer' : 'agent']))[0].seq);
      }
      return { id, seq };
    };
    const mode = async (id: string) => (await q(`select mode, handoff_reason from conversations where id = $1`, [id]))[0];

    beforeEach(async () => {
      published = [];
      ai = [];
      await owner.query('truncate messages, conversations, contacts, agent_configs cascade');
      await owner.query(`insert into agent_configs(tenant_id, business_name, auto_return_minutes) values ($1,'A',30), ($2,'B',null)`, [A, B]);
    });

    it('returns a quiet human chat to the AI, clears the handoff, tells the dashboard and answers an unanswered customer message', async () => {
      const c = await conv(A, 'human', 45, 'in');
      expect(await sweeper().sweep()).toBe(1);
      expect(await mode(c.id)).toEqual({ mode: 'ai', handoff_reason: null });
      expect(published.map((e) => e.name)).toEqual(['conversation:updated']);
      expect(published[0].data.conversation).toMatchObject({ id: c.id, mode: 'ai' });
      expect(ai).toHaveLength(1);
      expect(ai[0].data).toEqual({ tenantId: A, conversationId: c.id, triggerSeq: c.seq });
    });

    it('does not start an AI reply when the owner had the last word', async () => {
      const c = await conv(A, 'human', 45, 'out');
      expect(await sweeper().sweep()).toBe(1);
      expect((await mode(c.id)).mode).toBe('ai');
      expect(ai).toHaveLength(0);
    });

    it('leaves recent chats, paused chats, AI chats and shops without the setting alone', async () => {
      const recent = await conv(A, 'human', 5);
      const paused = await conv(A, 'paused', 500);
      const already = await conv(A, 'ai', 500);
      const optedOut = await conv(B, 'human', 500);
      expect(await sweeper().sweep()).toBe(0);
      expect((await mode(recent.id)).mode).toBe('human');
      expect((await mode(paused.id)).mode).toBe('paused');
      expect((await mode(already.id)).mode).toBe('ai');
      expect((await mode(optedOut.id)).mode).toBe('human');
      expect(published).toHaveLength(0);
    });

    it('ignores suspended shops', async () => {
      await owner.query(`update tenants set status = 'suspended' where id = $1`, [A]);
      const c = await conv(A, 'human', 500);
      expect(await sweeper().sweep()).toBe(0);
      expect((await mode(c.id)).mode).toBe('human');
      await owner.query(`update tenants set status = 'active' where id = $1`, [A]);
    });

    it('handles many chats of several shops in one sweep and is idempotent', async () => {
      await owner.query(`update agent_configs set auto_return_minutes = 10 where tenant_id = $1`, [B]);
      const mine = await Promise.all([conv(A, 'human', 31), conv(A, 'human', 99), conv(B, 'human', 11)]);
      expect(await sweeper().sweep()).toBe(3);
      for (const c of mine) expect((await mode(c.id)).mode).toBe('ai');
      expect(await sweeper().sweep()).toBe(0);
    });
  });
});

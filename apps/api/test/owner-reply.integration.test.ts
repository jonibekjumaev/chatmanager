import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';

// Needs a migrated database (TEST_OWNER_URL, TEST_APP_URL). Fake queues and events;
// real IngestService, AgentService and AutoReturnService against Postgres with RLS.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

run('owner replies from the Telegram app', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let A: string;
  let ai: unknown[];
  let outbound: unknown[];
  let published: { name: string; data: any }[];
  let IngestService: typeof import('../src/ingest/ingest.service').IngestService;
  let AgentService: typeof import('../src/agent/agent.service').AgentService;
  let AutoReturnService: typeof import('../src/agent/auto-return.service').AutoReturnService;
  let ProductSearchService: typeof import('../src/catalog/search.service').ProductSearchService;
  let KnowledgeService: typeof import('../src/knowledge/knowledge.service').KnowledgeService;

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const events = { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never;
  const aiQueue = { add: async (...a: unknown[]) => void ai.push(a) } as never;
  const sttQueue = { add: async () => undefined } as never;
  const ingest = () => new IngestService(dbs, events, aiQueue, sttQueue);

  const customerMsg = (over: Record<string, unknown> = {}) => ({
    channel: 'telegram' as const, connectionId: 'bcA', externalChatId: '77', externalMessageId: 'c1',
    from: { externalUserId: '77', name: 'Vali' }, text: 'Salom', sentAt: new Date(), ...over,
  });
  // What the adapter produces for an owner message: from is the customer (chat.id).
  const ownerMsg = (over: Record<string, unknown> = {}) => ({
    channel: 'telegram' as const, connectionId: 'bcA', externalChatId: '77', externalMessageId: 'o1',
    from: { externalUserId: '77' }, text: 'Ha, bor', sentAt: new Date(), ...over,
  });

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: appUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'x'.repeat(40), AI_ENABLED: 'true', AI_DEBOUNCE_MS: '0' });
    ({ IngestService } = await import('../src/ingest/ingest.service'));
    ({ AgentService } = await import('../src/agent/agent.service'));
    ({ AutoReturnService } = await import('../src/agent/auto-return.service'));
    ({ ProductSearchService } = await import('../src/catalog/search.service'));
    ({ KnowledgeService } = await import('../src/knowledge/knowledge.service'));
    const { DbService } = await import('../src/db/db.service');
    dbs = new DbService();
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    await owner.query(`insert into channel_connections(tenant_id, channel, connection_id) values ($1,'telegram','bcA')`, [A]);
    await owner.query(`insert into agent_configs(tenant_id, business_name, auto_return_minutes) values ($1,'Shop',30)`, [A]);
  });
  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });
  beforeEach(async () => {
    ai = [];
    outbound = [];
    published = [];
    await owner.query('truncate messages, leads, conversations, contacts, owner_notifications cascade');
  });

  it('saves the owner message as out/agent via channel_app, switches to human, queues nothing, notifies nobody', async () => {
    await ingest().ingest(customerMsg() as never);
    expect(ai).toHaveLength(1);
    ai = [];
    published = [];

    const r = await ingest().ingestOwnerReply(ownerMsg() as never, { raw: true });
    expect(r.status).toBe('saved');
    const [m] = await q(`select * from messages where external_message_id = 'o1'`);
    expect(m).toMatchObject({ direction: 'out', sent_by: 'agent', via: 'channel_app', status: 'sent', text: 'Ha, bor' });
    const [c] = await q(`select mode, last_message_text, unread_count from conversations`);
    expect(c).toEqual({ mode: 'human', last_message_text: 'Ha, bor', unread_count: 0 });
    expect(ai).toHaveLength(0);
    expect(await q(`select 1 from owner_notifications`)).toHaveLength(0);
    expect(published.map((e) => e.name)).toEqual(['message:new', 'conversation:updated']);
    expect(published[0].data.message).toMatchObject({ sentBy: 'agent', via: 'channel_app', direction: 'out' });
    // one contact: the customer
    expect(await q(`select external_user_id, name from contacts`)).toEqual([{ external_user_id: '77', name: 'Vali' }]);
  });

  it('the whole pilot story: customer asks -> AI is queued -> owner answers on the phone -> the next customer message does NOT wake the AI', async () => {
    const first = await ingest().ingest(customerMsg(), {});
    expect(first.status).toBe('saved');
    expect(ai).toHaveLength(1); // the AI will answer this one
    await ingest().ingestOwnerReply(ownerMsg(), {});
    expect((await q(`select mode from conversations`))[0].mode).toBe('human');
    await ingest().ingest(customerMsg({ externalMessageId: 'c2', text: 'Narxi qancha?' }), {});
    expect(ai).toHaveLength(1); // still just the first: the chat is with a person now
    const rows = await q(`select direction, sent_by, via, text from messages order by seq`);
    expect(rows.map((r) => `${r.direction}/${r.sent_by}/${r.via ?? '-'}`)).toEqual(['in/customer/-', 'out/agent/channel_app', 'in/customer/-']);
  });

  it('an owner message in a paused chat makes it a human chat (a person is clearly handling it)', async () => {
    await ingest().ingest(customerMsg(), {});
    await owner.query(`update conversations set mode = 'paused'`);
    await ingest().ingestOwnerReply(ownerMsg(), {});
    expect((await q(`select mode from conversations`))[0].mode).toBe('human');
  });

  it('an owner message that is only a file shows as [attachment] in the list', async () => {
    await ingest().ingest(customerMsg(), {});
    await ingest().ingestOwnerReply(ownerMsg({ text: undefined, attachments: [{ type: 'image', ref: 'f1' }] }), {});
    expect((await q(`select last_message_text from conversations`))[0].last_message_text).toBe('[attachment]');
  });

  it('the same update twice gives one message and one set of events', async () => {
    await ingest().ingest(customerMsg() as never);
    published = [];
    expect((await ingest().ingestOwnerReply(ownerMsg() as never)).status).toBe('saved');
    expect((await ingest().ingestOwnerReply(ownerMsg() as never)).status).toBe('duplicate');
    expect(await q(`select 1 from messages where external_message_id = 'o1'`)).toHaveLength(1);
    expect(published).toHaveLength(2);
  });

  it('a retried update does not take the chat back from the AI once it was given back', async () => {
    await ingest().ingest(customerMsg() as never);
    await ingest().ingestOwnerReply(ownerMsg() as never);
    await owner.query(`update conversations set mode = 'ai'`);
    await ingest().ingestOwnerReply(ownerMsg() as never);
    expect((await q(`select mode from conversations`))[0].mode).toBe('ai');
  });

  it('owner writes first: the chat is created in human mode with the customer as contact', async () => {
    const r = await ingest().ingestOwnerReply(ownerMsg() as never);
    expect(r.status).toBe('saved');
    expect(await q(`select mode, external_chat_id from conversations`)).toEqual([{ mode: 'human', external_chat_id: '77' }]);
    expect(await q(`select external_user_id from contacts`)).toEqual([{ external_user_id: '77' }]);
    expect(await q(`select 1 from messages`)).toHaveLength(1);
    expect(ai).toHaveLength(0);
  });

  it('an unknown business connection saves nothing', async () => {
    expect((await ingest().ingestOwnerReply(ownerMsg({ connectionId: 'nope' }) as never)).status).toBe('unknown_connection');
    expect(await q(`select 1 from messages`)).toHaveLength(0);
  });

  it('race: the AI passed its mode check, then the owner replies from the phone: the AI reply is dropped', async () => {
    await ingest().ingest(customerMsg() as never);
    const [{ id: conv }] = await q(`select id from conversations`);
    const [{ seq }] = await q(`select seq from messages`);
    const text = { content: [{ type: 'text', text: 'AI javobi' }], stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'fake', raw: [] };
    const llm = {
      complete: async () => {
        await ingest().ingestOwnerReply(ownerMsg() as never); // owner answers while the model is thinking
        return text;
      },
    };
    const agent = new AgentService(
      dbs, events, llm as never,
      { add: async (...a: unknown[]) => void outbound.push(a) } as never,
      { historyLimit: 20, maxSteps: 3, maxTokens: 100 },
      new ProductSearchService(dbs, null),
      { add: async () => undefined } as never,
      new KnowledgeService(dbs),
    );
    expect(await agent.reply({ tenantId: A, conversationId: conv, triggerSeq: Number(seq) })).toEqual({ status: 'dropped', reason: 'mode_changed' });
    expect(await q(`select 1 from messages where sent_by = 'ai'`)).toHaveLength(0);
    expect(outbound).toHaveLength(0);
    expect((await q(`select mode from conversations`))[0].mode).toBe('human');
  });

  describe('auto-return', () => {
    const sweeper = () => new AutoReturnService(dbs, events, aiQueue);
    const quietChat = async () => {
      await ingest().ingest(customerMsg({ sentAt: new Date(Date.now() - 3 * 3600_000) }) as never);
      await owner.query(`update conversations set mode = 'human', last_message_at = now() - interval '40 minutes'`);
    };

    it('without an owner message a quiet chat goes back to the AI (control)', async () => {
      await quietChat();
      expect(await sweeper().sweep()).toBe(1);
      expect((await q(`select mode from conversations`))[0].mode).toBe('ai');
    });

    it('an owner message from the phone restarts the quiet timer', async () => {
      await quietChat();
      await ingest().ingestOwnerReply(ownerMsg({ sentAt: new Date() }) as never);
      expect(await sweeper().sweep()).toBe(0);
      expect((await q(`select mode from conversations`))[0].mode).toBe('human');
    });
  });
});

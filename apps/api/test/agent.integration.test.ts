import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/llm/llm.client';

// Needs a migrated database (TEST_OWNER_URL, TEST_APP_URL). No Redis or API key: the LLM,
// the events and the queues are fakes, so this runs the real agent loop, tools and RLS.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 0 };
const text = (t: string): LlmResponse => ({ content: [{ type: 'text', text: t }], stopReason: 'end_turn', usage, model: 'fake', raw: [] });
const toolUse = (name: string, input: unknown, id = `tu_${Math.random()}`): LlmResponse => ({
  content: [{ type: 'tool_use', id, name, input }], stopReason: 'tool_use', usage, model: 'fake', raw: [{ type: 'tool_use', id, name, input }],
});

class FakeLlm implements LlmClient {
  calls: LlmRequest[] = [];
  constructor(public script: (req: LlmRequest, n: number) => LlmResponse | Promise<LlmResponse>) {}
  async complete(req: LlmRequest) {
    this.calls.push(structuredClone(req));
    return this.script(req, this.calls.length);
  }
}

run('AI agent', () => {
  let owner: Pool;
  let A: string;
  let B: string;
  let conv: string;
  let trigger: number;
  let productA: string;
  let productB: string;
  let published: { name: string; data: any }[];
  let queued: { tenantId: string; messageId: string }[];
  let notified: { tenantId: string; notificationId: string }[];
  let dbs: import('../src/db/db.service').DbService;
  let AgentService: typeof import('../src/agent/agent.service').AgentService;
  let ProductSearchService: typeof import('../src/catalog/search.service').ProductSearchService;
  let KnowledgeService: typeof import('../src/knowledge/knowledge.service').KnowledgeService;

  const make = (llm: LlmClient, maxSteps = 6) =>
    new AgentService(
      dbs,
      { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never,
      llm,
      { add: async (_n: string, d: { tenantId: string; messageId: string }) => void queued.push(d) } as never,
      { historyLimit: 20, maxSteps, maxTokens: 1000 },
      new ProductSearchService(dbs, null),
      { add: async (_n: string, d: { tenantId: string; notificationId: string }) => void notified.push(d) } as never,
      new KnowledgeService(dbs),
    );
  const job = () => ({ tenantId: A, conversationId: conv, triggerSeq: trigger });
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-1';
    process.env.JWT_SECRET = 'x'.repeat(40);
    ({ AgentService } = await import('../src/agent/agent.service'));
    ({ ProductSearchService } = await import('../src/catalog/search.service'));
    ({ KnowledgeService } = await import('../src/knowledge/knowledge.service'));
    const { DbService } = await import('../src/db/db.service');
    dbs = new DbService();
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    B = (await q(`insert into tenants(name, slug) values ('B','b') returning id`))[0].id;
    for (const t of [A, B]) {
      await owner.query(`insert into agent_configs(tenant_id, business_name, rules) values ($1, 'Shop', '["Delivery in Termiz"]')`, [t]);
    }
    productA = (await q(`insert into products(tenant_id, name, import_key, content_hash, category, price, allergens, description) values ($1,'Praga tort','praga tort','h','cake',250000,'{nuts}','Chocolate cake') returning id`, [A]))[0].id;
    await owner.query(`insert into products(tenant_id, name, import_key, content_hash, category, price, allergens) values ($1,'Napoleon tort','napoleon tort','h','cake',180000,'{gluten}')`, [A]);
    await owner.query(`insert into products(tenant_id, name, import_key, content_hash, category, price) values ($1,'Medovik tort','medovik tort','h','cake',150000)`, [A]);
    productB = (await q(`insert into products(tenant_id, name, import_key, content_hash, category, price) values ($1,'Praga tort','praga tort','h','cake',999) returning id`, [B]))[0].id;
  });

  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });

  beforeEach(async () => {
    published = [];
    queued = [];
    notified = [];
    await owner.query('truncate messages, leads, conversations, contacts, owner_notifications, product_interest_events cascade');
    const c = (await q(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram','1','Ali') returning id`, [A]))[0].id;
    conv = (await q(
      `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text)
       values ($1,'telegram','1','bc',$2, now(), 'x') returning id`, [A, c]))[0].id;
    trigger = Number((await q(
      `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text)
       values ($1,$2,'telegram','m1','in','customer','received','Praga tort narxi qancha?') returning seq`, [A, conv]))[0].seq);
  });

  it('answers with a plain reply, stores usage and config version, queues the send', async () => {
    const llm = new FakeLlm(() => text('Salom! Praga tort 250 000 so\'m.'));
    const r = await make(llm).reply(job());
    expect(r.status).toBe('replied');
    const [m] = await q(`select * from messages where direction='out'`);
    expect(m).toMatchObject({ sent_by: 'ai', status: 'pending', config_version: 1 });
    expect(m.usage).toMatchObject({ inputTokens: 100, outputTokens: 20, model: 'fake', steps: 1 });
    expect(queued).toEqual([{ tenantId: A, messageId: m.id }]);
    expect(published.map((e) => e.name)).toEqual(['ai:typing', 'message:new', 'conversation:updated']);
    expect((await q(`select mode from conversations`))[0].mode).toBe('ai');
    // The model got the shop's rules in the system prompt and the customer's text.
    expect(llm.calls[0].system).toContain('Delivery in Termiz');
    expect(llm.calls[0].messages).toEqual([{ role: 'user', content: 'Praga tort narxi qancha?' }]);
  });

  it('search_knowledge answers from this shop\'s knowledge base only', async () => {
    await owner.query(`truncate knowledge_items`);
    await owner.query(`insert into knowledge_items(tenant_id, title, content) values ($1,'Yetkazib berish','Termiz bo‘ylab 20 000 so‘m'), ($2,'Yetkazib berish','Boshqa do‘kon: bepul')`, [A, B]);
    let toolResult = '';
    const llm = new FakeLlm((req, n) => {
      if (n === 1) return toolUse('search_knowledge', { query: 'yetkazib berish narxi' });
      const last = req.messages.at(-1)!.content as { content?: string }[];
      toolResult = JSON.stringify(last);
      return text('20 000 so\'m');
    });
    expect((await make(llm).reply(job())).status).toBe('replied');
    expect(toolResult).toContain('20 000');
    expect(toolResult).not.toContain('Boshqa do');
    expect(llm.calls[0].tools?.map((t) => t.name)).toContain('search_knowledge');
    expect(llm.calls[0].system).toContain('search_knowledge');
  });

  it('search_knowledge with an empty query is a tool error, not a crash', async () => {
    const llm = new FakeLlm((req, n) => (n === 1 ? toolUse('search_knowledge', { query: '' }) : text('Bilmayman')));
    expect((await make(llm).reply(job())).status).toBe('replied');
    expect(JSON.stringify(llm.calls[1].messages.at(-1))).toContain('invalid arguments');
  });

  describe('subscription', () => {
    const setPlan = (plan: string, trial: string, paid: string | null) =>
      owner.query(`update tenants set plan = $1, trial_ends_at = now() + $2::interval, paid_until = ${paid ? `now() + '${paid}'::interval` : 'null'} where id = $3`, [plan, trial, A]);
    afterEach(() => setPlan('trial', '14 days', null));

    it('an ended trial: no model call, no reply, one warning to the owner', async () => {
      await setPlan('trial', '-1 day', null);
      const llm = new FakeLlm(() => text('should not be called'));
      expect(await make(llm).reply(job())).toEqual({ status: 'skipped', reason: 'subscription_expired' });
      expect(llm.calls).toHaveLength(0);
      expect(queued).toHaveLength(0);
      expect(notified).toHaveLength(1);
      const rows = await q(`select ref_id from owner_notifications where kind = 'subscription'`);
      expect(rows).toHaveLength(1);
      expect(rows[0].ref_id).toMatch(/^expired:trial:/);
      // the customer writes again: still silent, but the owner is not warned twice
      await make(llm).reply(job());
      expect(notified).toHaveLength(1);
      expect(await q(`select 1 from owner_notifications where kind = 'subscription'`)).toHaveLength(1);
      // the chat stays in AI mode: when the owner pays, the AI simply continues
      expect((await q(`select mode from conversations where id = $1`, [conv]))[0].mode).toBe('ai');
    });

    it('a paid plan answers even though the trial is long over', async () => {
      await setPlan('basic', '-30 days', '10 days');
      expect((await make(new FakeLlm(() => text('ok'))).reply(job())).status).toBe('replied');
    });

    it('a lapsed paid plan is silent too', async () => {
      await setPlan('pro', '30 days', '-1 hour');
      const llm = new FakeLlm(() => text('no'));
      expect(await make(llm).reply(job())).toEqual({ status: 'skipped', reason: 'subscription_expired' });
      expect((await q(`select ref_id from owner_notifications where kind = 'subscription'`))[0].ref_id).toMatch(/^expired:pro:/);
    });

    it('another shop\'s plan does not matter', async () => {
      await owner.query(`update tenants set trial_ends_at = now() - interval '1 day' where id = $1`, [B]);
      expect((await make(new FakeLlm(() => text('ok'))).reply(job())).status).toBe('replied');
      await owner.query(`update tenants set trial_ends_at = now() + interval '14 days' where id = $1`, [B]);
    });
  });

  describe('monthly token limit', () => {
    // Past AI replies live in another conversation, so they do not make this one look answered.
    const spend = async (tenant: string, tokens: number, when = 'now()') => {
      const c = (await q(`select contact_id from conversations where id = $1`, [conv]))[0].contact_id;
      const other = (await q(
        `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at)
         values ($1,'telegram',$2,'bc',$3, now()) returning id`, [tenant, `old-${Math.random()}`, c]))[0].id;
      return owner.query(
        `insert into messages(tenant_id, conversation_id, channel, direction, sent_by, status, text, usage, created_at)
         values ($1,$2,'telegram','out','ai','sent','old', $3::jsonb, ${when})`,
        [tenant, other, JSON.stringify({ inputTokens: tokens - 10, outputTokens: 10, cacheReadTokens: 999999 })],
      );
    };
    afterEach(() => owner.query(`update tenants set monthly_token_limit = null`));

    it('does not call the model once the limit is reached: hands off and tells the owner', async () => {
      await owner.query(`update tenants set monthly_token_limit = 1000 where id = $1`, [A]);
      await spend(A, 1000);
      const llm = new FakeLlm(() => text('should not be called'));
      const r = await make(llm).reply(job());
      expect(r).toEqual({ status: 'handed_off', reason: 'monthly_limit' });
      expect(llm.calls).toHaveLength(0);
      const [c] = await q(`select mode, handoff_reason from conversations where id = $1`, [conv]);
      expect(c).toMatchObject({ mode: 'human', handoff_reason: 'Oylik AI limiti tugadi' });
      expect(notified).toHaveLength(1);
      expect(await q(`select 1 from owner_notifications where kind = 'handoff'`)).toHaveLength(1);
    });

    it('still answers below the limit; cache tokens and last month do not count', async () => {
      await owner.query(`update tenants set monthly_token_limit = 1000 where id = $1`, [A]);
      await spend(A, 5000, `date_trunc('month', now() at time zone 'utc') - interval '1 day'`);
      await spend(A, 900);
      const r = await make(new FakeLlm(() => text('ok'))).reply(job());
      expect(r.status).toBe('replied');
    });

    it('0 means unlimited, and another shop\'s use does not count', async () => {
      await owner.query(`update tenants set monthly_token_limit = 0 where id = $1`, [A]);
      await spend(A, 10_000_000);
      expect((await make(new FakeLlm(() => text('ok'))).reply(job())).status).toBe('replied');
    });
  });

  it('runs the tool loop: search_products sees only this shop\'s products', async () => {
    const llm = new FakeLlm((_req, n) => (n === 1 ? toolUse('search_products', { query: 'praga' }) : text('250 000 so\'m')));
    await make(llm).reply(job());
    const result = JSON.parse((llm.calls[1].messages.at(-1)!.content as any)[0].content);
    expect(result.count).toBe(1);
    expect(result.products[0]).toMatchObject({ id: productA, price: '250000.00', allergens: ['nuts'] });
    expect(JSON.stringify(result)).not.toContain('"price":"999');
  });

  describe('product interest events', () => {
    const events = () => q(`select * from product_interest_events order by created_at, id`);
    const search = (query: unknown) =>
      new FakeLlm((_req, n) => (n === 1 ? toolUse('search_products', { query }) : text('ok')));

    it('records a matched search with the product and its stock state', async () => {
      await owner.query(`update products set is_available = false where id = $1`, [productA]);
      await make(search('praga')).reply(job());
      const rows = await events();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tenant_id: A, product_id: productA, matched: true, was_available: false, query: 'praga', source: 'ai_search' });
      expect(rows[0].conversation_id).toBe(conv);
    });

    it('records a miss once, without a product', async () => {
      await make(search('velosiped')).reply(job());
      const rows = await events();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ product_id: null, matched: false, was_available: null, query: 'velosiped' });
    });

    it('does not record an empty query (list the catalog) or a failed validation', async () => {
      await make(search('')).reply(job());
      expect(await events()).toHaveLength(0);
    });

    it('a failing write never breaks the answer', async () => {
      await owner.query(`alter table product_interest_events rename to pie_tmp`);
      try {
        const llm = search('praga');
        await make(llm).reply(job());
        expect(queued).toHaveLength(1); // the reply still went out
      } finally {
        await owner.query(`alter table pie_tmp rename to product_interest_events`);
      }
    });

    it('the playground (dry run) writes nothing', async () => {
      const { ToolExecutor } = await import('../src/agent/tools');
      const exec = new ToolExecutor(dbs, { publish: async () => {} } as never, { tenantId: A, conversationId: conv, dryRun: true }, { handoff: async () => {}, notifyOwner: async () => {} }, new ProductSearchService(dbs, null), new KnowledgeService(dbs));
      await exec.run('search_products', { query: 'praga' });
      expect(await events()).toHaveLength(0);
    });
  });

  it('search filters by price and allergen, and keeps unknown allergens visible as null', async () => {
    let out: any;
    const llm = new FakeLlm((req, n) => {
      if (n === 1) return toolUse('search_products', { query: 'tort', max_price: 200000, exclude_allergens: ['Gluten'] });
      out = JSON.parse((req.messages.at(-1)!.content as any)[0].content);
      return text('ok');
    });
    await make(llm).reply(job());
    expect(out.products.map((p: any) => p.name)).toEqual(['Medovik tort']);
    expect(out.products[0].allergens).toBeNull();
  });

  it('get_product cannot read another shop\'s product', async () => {
    let out: any;
    const llm = new FakeLlm((req, n) => {
      if (n === 1) return toolUse('get_product', { product_id: productB });
      out = (req.messages.at(-1)!.content as any)[0];
      return text('ok');
    });
    await make(llm).reply(job());
    expect(out.isError).toBe(true);
    expect(out.content).toContain('not found');
    expect(out.content).not.toContain('999');
  });

  it('create_lead saves a normalised lead once, updates the contact, publishes lead:new', async () => {
    const call = () => toolUse('create_lead', { name: 'Ali', phone: '90 123 45 67', product_id: productA, note: '2 kg' });
    let n2 = 0;
    const llm = new FakeLlm((_r, n) => (n === 1 || n === 2 ? call() : (n2++, text('Rahmat!'))));
    await make(llm).reply(job());
    const leads = await q(`select * from leads`);
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ phone: '+998901234567', name: 'Ali', product_id: productA, status: 'new' });
    expect((await q(`select phone from contacts`))[0].phone).toBe('+998901234567');
    expect(published.filter((e) => e.name === 'lead:new')).toHaveLength(1);
    // the owner is told exactly once, even though the model called the tool twice
    const notes = await q(`select kind, ref_id, status from owner_notifications`);
    expect(notes).toEqual([{ kind: 'lead', ref_id: leads[0].id, status: 'pending' }]);
    expect(notified).toHaveLength(1);
  });

  it('a lead is still saved and recorded for the owner when the notify queue is down', async () => {
    const llm = new FakeLlm((_r, n) => (n === 1 ? toolUse('create_lead', { name: 'Ali', phone: '901234567' }) : text('Rahmat!')));
    const svc = new AgentService(
      dbs,
      { publish: async () => undefined } as never,
      llm,
      { add: async () => undefined } as never,
      { historyLimit: 20, maxSteps: 6, maxTokens: 1000 },
      new ProductSearchService(dbs, null),
      { add: async () => { throw new Error('redis down'); } } as never,
    );
    await svc.reply(job());
    expect(await q(`select 1 from leads`)).toHaveLength(1);
    // the sweeper will pick this row up
    expect((await q(`select status from owner_notifications`))[0].status).toBe('pending');
  });

  it('create_lead rejects an invalid phone and tells the model', async () => {
    let out: any;
    const llm = new FakeLlm((req, n) => {
      if (n === 1) return toolUse('create_lead', { name: 'Ali', phone: '12345' });
      out = (req.messages.at(-1)!.content as any)[0];
      return text('Telefon raqamingizni qayta yuboring');
    });
    await make(llm).reply(job());
    expect(out.isError).toBe(true);
    expect(await q(`select 1 from leads`)).toHaveLength(0);
  });

  it('tool arguments are validated; the model gets an error, the loop goes on', async () => {
    let out: any;
    const llm = new FakeLlm((req, n) => {
      if (n === 1) return toolUse('get_product', { product_id: 'not-a-uuid' });
      out = (req.messages.at(-1)!.content as any)[0];
      return text('ok');
    });
    expect((await make(llm).reply(job())).status).toBe('replied');
    expect(out.isError).toBe(true);
  });

  it('handoff_to_human switches mode, stores the reason, and still sends the closing message', async () => {
    const llm = new FakeLlm((_r, n) => (n === 1 ? toolUse('handoff_to_human', { reason: 'Customer complains' }) : text('Egamiz tez orada javob beradi.')));
    const r = await make(llm).reply(job());
    expect(r.status).toBe('replied');
    expect((await q(`select mode, handoff_reason from conversations where id = $1`, [conv]))[0]).toEqual({ mode: 'human', handoff_reason: 'Customer complains' });
    expect(await q(`select 1 from messages where direction='out'`)).toHaveLength(1);
    // the owner is alerted with the reason's conversation, once
    const notes = await q(`select kind, ref_id from owner_notifications`);
    expect(notes).toHaveLength(1);
    expect(notes[0].kind).toBe('handoff');
    expect(notes[0].ref_id.startsWith(`${conv}:`)).toBe(true);
    expect(notified).toHaveLength(1);
  });

  it('a second handoff of an already-human chat does not alert the owner again', async () => {
    const svc = make(new FakeLlm(() => text('x')));
    await svc.handoff(A, conv, 'first reason');
    await svc.handoff(A, conv, 'second reason');
    expect(await q(`select 1 from owner_notifications`)).toHaveLength(1);
    expect((await q(`select handoff_reason from conversations`))[0].handoff_reason).toBe('first reason');
  });

  it('does not call the model when the chat is not in ai mode', async () => {
    await owner.query(`update conversations set mode='human'`);
    const llm = new FakeLlm(() => text('x'));
    expect(await make(llm).reply(job())).toEqual({ status: 'skipped', reason: 'not_ai_mode' });
    expect(llm.calls).toHaveLength(0);
  });

  it('drops the reply when a human takes over while the model is thinking (race)', async () => {
    const llm = new FakeLlm(async () => {
      await owner.query(`update conversations set mode='human'`);
      return text('late AI reply');
    });
    expect(await make(llm).reply(job())).toEqual({ status: 'dropped', reason: 'mode_changed' });
    expect(await q(`select 1 from messages where direction='out'`)).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('drops the reply when the customer writes again while the model is thinking', async () => {
    const llm = new FakeLlm(async () => {
      await owner.query(
        `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text)
         values ($1,$2,'telegram','m2','in','customer','received','yana savol')`, [A, conv]);
      return text('stale reply');
    });
    expect(await make(llm).reply(job())).toEqual({ status: 'dropped', reason: 'superseded' });
    expect(queued).toHaveLength(0);
  });

  it('an older job is superseded by a newer customer message without calling the model', async () => {
    await owner.query(
      `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text)
       values ($1,$2,'telegram','m2','in','customer','received','yana')`, [A, conv]);
    const llm = new FakeLlm(() => text('x'));
    expect(await make(llm).reply(job())).toEqual({ status: 'skipped', reason: 'superseded' });
    expect(llm.calls).toHaveLength(0);
  });

  it('a retried job never answers twice', async () => {
    const llm = new FakeLlm(() => text('Salom'));
    const svc = make(llm);
    expect((await svc.reply(job())).status).toBe('replied');
    expect(await svc.reply(job())).toEqual({ status: 'skipped', reason: 'already_answered' });
    expect(await q(`select 1 from messages where direction='out'`)).toHaveLength(1);
  });

  it.each([['refusal'], ['max_tokens']] as const)('hands off instead of sending a %s response', async (stopReason) => {
    const llm = new FakeLlm(() => ({ ...text('partial'), stopReason }));
    const r = await make(llm).reply(job());
    expect(r.status).toBe('handed_off');
    expect((await q(`select mode from conversations`))[0].mode).toBe('human');
    expect(await q(`select 1 from messages where direction='out'`)).toHaveLength(0);
  });

  it('hands off when the model loops on tools forever', async () => {
    const llm = new FakeLlm(() => toolUse('search_products', { query: 'tort' }));
    const r = await make(llm, 3).reply(job());
    expect(r).toMatchObject({ status: 'handed_off' });
    expect(llm.calls).toHaveLength(3);
  });

  it('propagates an LLM outage (so the queue retries) and handleFailure gives the chat to a human', async () => {
    const llm = new FakeLlm(() => { throw new Error('529 overloaded'); });
    const svc = make(llm);
    await expect(svc.reply(job())).rejects.toThrow('overloaded');
    expect((await q(`select mode from conversations`))[0].mode).toBe('ai');
    await svc.handleFailure(job(), new Error('529 overloaded'));
    expect((await q(`select mode, handoff_reason from conversations where id = $1`, [conv]))[0]).toEqual({ mode: 'human', handoff_reason: 'The AI assistant was unavailable' });
    expect(await q(`select 1 from owner_notifications where kind='handoff'`)).toHaveLength(1);
  });
});

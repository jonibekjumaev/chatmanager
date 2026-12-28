import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import IORedis from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/llm/llm.client';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };
const text = (t: string): LlmResponse => ({ content: [{ type: 'text', text: t }], stopReason: 'end_turn', usage, model: 'fake', raw: [] });
const toolUse = (name: string, input: unknown): LlmResponse => ({
  content: [{ type: 'tool_use', id: `tu_${name}`, name, input }], stopReason: 'tool_use', usage, model: 'fake', raw: [{ type: 'tool_use', id: `tu_${name}`, name, input }],
});
class FakeLlm implements LlmClient {
  calls: LlmRequest[] = [];
  script: (req: LlmRequest, n: number) => LlmResponse = () => text('Salom!');
  async complete(req: LlmRequest) {
    this.calls.push(structuredClone(req));
    return this.script(req, this.calls.length);
  }
}

run('agent playground', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: IORedis;
  let A: string;
  let B: string;
  let tokenOwner: string;
  let tokenAgent: string;
  let productA: string;
  const llm = new FakeLlm();
  const api = () => request(app.getHttpServer());
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const login = async (login: string) => (await api().post('/auth/login').send({ shop: 'shop-a', login, password: PASSWORD })).body.accessToken as string;
  const play = (body: unknown, token = tokenOwner) => api().post('/agent-config/playground').set('Authorization', `Bearer ${token}`).send(body as object);
  const chat = (...texts: string[]) => ({ messages: texts.map((t) => ({ role: 'user', text: t })).slice(-1) });
  const counts = async () => (await q(`select (select count(*) from messages)::int m, (select count(*) from leads)::int l, (select count(*) from owner_notifications)::int n, (select count(*) from conversations)::int c`))[0];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48),
      AI_ENABLED: 'true', ANTHROPIC_API_KEY: 'unused-fake', THROTTLE_DISABLED: 'true',
    });
    const { AppModule } = await import('../src/app.module');
    const { LLM_CLIENT } = await import('../src/llm/llm.client');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    redis = new IORedis(redisUrl!);
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    const mk = async (slug: string) => {
      const t = (await q(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug]))[0].id;
      await q(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [t, hash]);
      await q(`insert into users(tenant_id, login, name, role, password_hash) values ($1,'agent','Agent','agent',$2)`, [t, hash]);
      return t as string;
    };
    A = await mk('shop-a');
    B = await mk('shop-b');
    await q(`insert into agent_configs(tenant_id, business_name) values ($1,'Termiz Tort')`, [A]);
    productA = (await q(`insert into products(tenant_id, name, import_key, content_hash, price) values ($1,'Napoleon tort','napoleon tort','h',150000) returning id`, [A]))[0].id;
    await q(`insert into products(tenant_id, name, import_key, content_hash) values ($1,'Boshqa do''kon tort','boshqa tort','h')`, [B]);

    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LLM_CLIENT).useValue(llm)
      .compile();
    app = mod.createNestApplication();
    await app.init();
    tokenOwner = await login('owner');
    tokenAgent = await login('agent');
  });
  afterAll(async () => {
    await app?.close();
    await redis?.quit();
    await owner?.end();
  });
  beforeEach(async () => {
    llm.calls = [];
    llm.script = () => text('Salom! Qanday yordam bera olaman?');
    const keys = await redis.keys('cm:playground:*');
    if (keys.length) await redis.del(...keys);
  });

  it('requires an owner', async () => {
    expect((await api().post('/agent-config/playground').send(chat('x'))).status).toBe(401);
    expect((await play(chat('salom'), tokenAgent)).status).toBe(403);
    expect(llm.calls).toHaveLength(0);
  });

  it('validates the input without calling the model', async () => {
    expect((await play({ messages: [] })).status).toBe(400);
    expect((await play({})).status).toBe(400);
    expect((await play({ messages: [{ role: 'user', text: '   ' }] })).status).toBe(400);
    expect((await play({ messages: [{ role: 'user', text: 'x'.repeat(1001) }] })).status).toBe(400);
    expect((await play({ messages: Array(21).fill({ role: 'user', text: 'x' }) })).status).toBe(400);
    expect((await play({ messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }] })).status).toBe(400);
    expect((await play({ messages: [{ role: 'system', text: 'a' }] })).status).toBe(400);
    expect(llm.calls).toHaveLength(0);
  });

  it('returns the reply and saves nothing', async () => {
    const before = await counts();
    const r = await play(chat('Assalomu alaykum'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'replied', reply: 'Salom! Qanday yordam bera olaman?', handoff: null, toolCalls: [] });
    expect(await counts()).toEqual(before);
  });

  it('sends the conversation so far to the model, in order', async () => {
    await play({ messages: [{ role: 'user', text: 'Tort bormi?' }, { role: 'assistant', text: 'Ha' }, { role: 'user', text: 'Narxi?' }] });
    expect(llm.calls[0]!.messages.map((m) => [m.role, m.content])).toEqual([['user', 'Tort bormi?'], ['assistant', 'Ha'], ['user', 'Narxi?']]);
  });

  it('uses unsaved edits when given, and the saved settings otherwise', async () => {
    await play({ ...chat('salom'), config: { businessName: 'Yangi Nom Qandolat', rules: ['Doim "Hurmatli mijoz" deb boshlang'] } });
    expect(llm.calls[0]!.system).toContain('Yangi Nom Qandolat');
    expect(llm.calls[0]!.system).toContain('Hurmatli mijoz');
    await play(chat('salom'));
    expect(llm.calls[1]!.system).toContain('Termiz Tort');
    expect(llm.calls[1]!.system).not.toContain('Yangi Nom');
    // and trying a draft did not change the saved settings
    expect((await q(`select business_name from agent_configs where tenant_id=$1`, [A]))[0].business_name).toBe('Termiz Tort');
  });

  it('tells the owner to save settings first when there are none', async () => {
    await q(`delete from agent_configs where tenant_id=$1`, [A]);
    try {
      const r = await play(chat('salom'));
      expect(r.body).toMatchObject({ status: 'failed', reason: expect.stringMatching(/saqlang/) });
      expect(llm.calls).toHaveLength(0);
    } finally {
      await q(`insert into agent_configs(tenant_id, business_name) values ($1,'Termiz Tort')`, [A]);
    }
  });

  it('shows the tools the model used; search sees only this shop\'s products', async () => {
    llm.script = (_r, n) => (n === 1 ? toolUse('search_products', { query: 'tort' }) : text('Napoleon tort bor.'));
    const r = await play(chat('Tort bormi?'));
    expect(r.body.toolCalls).toHaveLength(1);
    expect(r.body.toolCalls[0]).toMatchObject({ name: 'search_products', isError: false });
    expect(r.body.toolCalls[0].result).toContain('Napoleon tort');
    expect(r.body.toolCalls[0].result).not.toContain('Boshqa');
  });

  it('create_lead is simulated: reported to the owner, but no lead and no notification exist', async () => {
    const before = await counts();
    llm.script = (_r, n) => (n === 1 ? toolUse('create_lead', { name: 'Ali', phone: '90 123 45 67', product_id: productA }) : text('Rahmat, buyurtmangiz qabul qilindi.'));
    const r = await play(chat('Buyurtma beraman'));
    expect(r.body.status).toBe('replied');
    expect(r.body.toolCalls[0]).toMatchObject({ name: 'create_lead', isError: false });
    expect(await counts()).toEqual(before);
  });

  it('create_lead still validates the phone, like in a real chat', async () => {
    llm.script = (_r, n) => (n === 1 ? toolUse('create_lead', { name: 'Ali', phone: '123' }) : text('Raqamni qayta yozing'));
    const r = await play(chat('Buyurtma'));
    expect(r.body.toolCalls[0]).toMatchObject({ name: 'create_lead', isError: true });
  });

  it('create_lead rejects another shop\'s product here too', async () => {
    const other = (await q(`select id from products where tenant_id=$1`, [B]))[0].id;
    llm.script = (_r, n) => (n === 1 ? toolUse('create_lead', { name: 'Ali', phone: '901234567', product_id: other }) : text('x'));
    const r = await play(chat('Buyurtma'));
    expect(r.body.toolCalls[0].isError).toBe(true);
  });

  it('handoff is reported as "would hand off" and no conversation changes', async () => {
    const before = await counts();
    llm.script = (_r, n) => (n === 1 ? toolUse('handoff_to_human', { reason: 'Mijoz shikoyat qilmoqda' }) : text('Egamiz tez orada javob beradi.'));
    const r = await play(chat('Hammasi yomon!'));
    expect(r.body).toMatchObject({ status: 'replied', handoff: 'Mijoz shikoyat qilmoqda' });
    expect(await counts()).toEqual(before);
  });

  it('a model refusal or empty answer comes back as a readable failure, not a 500', async () => {
    llm.script = () => ({ content: [], stopReason: 'refusal', usage, model: 'fake', raw: [] });
    const r = await play(chat('x'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'failed', reason: expect.stringMatching(/refusal/) });
  });

  it('an LLM outage is a generic 502 that does not leak details', async () => {
    llm.script = () => { throw new Error('529 overloaded sk-ant-secret-detail'); };
    const r = await play(chat('x'));
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toMatch(/secret|529/);
  });

  it('is capped per shop per day to protect the token budget', async () => {
    const day = new Date().toISOString().slice(0, 10);
    await redis.set(`cm:playground:${A}:${day}`, '200');
    expect((await play(chat('x'))).status).toBe(429);
    expect(llm.calls).toHaveLength(0);
    // another shop is not affected by this shop's counter
    expect(await redis.get(`cm:playground:${B}:${day}`)).toBeNull();
  });
});

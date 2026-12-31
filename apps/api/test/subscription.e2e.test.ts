import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { spawnSync } from 'node:child_process';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedUser } from './seed';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

run('subscription: API and admin script', () => {
  let app: INestApplication;
  let owner: Pool;
  let tOwner: string;
  let tStaff: string;

  const api = () => request(app.getHttpServer());
  const login = async (shop: string, login: string) =>
    (await api().post('/auth/login').send({ shop, login, password: PASSWORD })).body.accessToken as string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const plan = (...args: string[]) =>
    spawnSync('pnpm', ['exec', 'tsx', 'src/scripts/plan.ts', ...args], { env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl }, encoding: 'utf8' });

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48), THROTTLE_DISABLED: 'true' });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    const t = (await owner.query(`insert into tenants(name, slug) values ('Shop','shop-a') returning id`)).rows[0].id;
    await seedUser(owner, t, 'owner', 'O', 'owner', hash);
    await seedUser(owner, t, 'agent', 'A', 'operator', hash);
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    tOwner = await login('shop-a', 'owner');
    tStaff = await login('shop-a', 'agent');
  });
  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('a new shop starts a 14-day trial', async () => {
    const r = await api().get('/subscription').set(as(tOwner));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ plan: 'trial', state: 'trial', active: true, daysLeft: 14 });
    expect(r.body.tokens).toMatchObject({ used: 0 });
  });

  it('is for the owner only', async () => {
    expect((await api().get('/subscription')).status).toBe(401);
    expect((await api().get('/subscription').set(as(tStaff))).status).toBe(403);
  });

  it('admin script: paid adds days, extends a running period, and turns the AI back on', async () => {
    await owner.query(`update tenants set trial_ends_at = now() - interval '1 day'`);
    expect((await api().get('/subscription').set(as(tOwner))).body).toMatchObject({ state: 'expired', active: false, daysLeft: 0 });

    const a = plan('paid', 'shop-a', '30');
    expect(a.status, a.stderr).toBe(0);
    expect(a.stdout).toContain('plan=basic, paid, 30 days left');
    expect((await api().get('/subscription').set(as(tOwner))).body).toMatchObject({ plan: 'basic', state: 'paid', active: true, daysLeft: 30 });
    const base = (await api().get('/subscription').set(as(tOwner))).body.tokens.limit;

    const b = plan('paid', 'shop-a', '30', 'pro');
    expect(b.stdout).toContain('plan=pro, paid, 60 days left');
    // pro has a bigger monthly AI budget than basic
    expect((await api().get('/subscription').set(as(tOwner))).body.tokens.limit).toBe(base * 3);
  });

  it('admin script: refuses nonsense and unknown shops', () => {
    expect(plan('paid', 'shop-a', '0').status).toBe(1);
    expect(plan('paid', 'shop-a', '5', 'gold').status).toBe(1);
    expect(plan('paid', 'nope', '5').status).toBe(1);
    expect(plan('status', 'shop-a').stdout).toContain('plan=pro');
  });

  it('admin script: trial resets to a trial', () => {
    const r = plan('trial', 'shop-a', '7');
    expect(r.stdout).toContain('plan=trial, trial, 7 days left');
  });
});

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;

run('agent playground with AI switched off', () => {
  let app: INestApplication;
  let owner: Pool;
  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48), AI_ENABLED: 'false' });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    const t = (await owner.query(`insert into tenants(name, slug) values ('s','shop-a') returning id`)).rows[0].id;
    await owner.query(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [t, await hashPassword('correct horse battery')]);
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  it('says clearly that the assistant is off instead of failing obscurely', async () => {
    const token = (await request(app.getHttpServer()).post('/auth/login').send({ shop: 'shop-a', login: 'owner', password: 'correct horse battery' })).body.accessToken;
    const r = await request(app.getHttpServer()).post('/agent-config/playground').set('Authorization', `Bearer ${token}`).send({ messages: [{ role: 'user', text: 'salom' }] });
    expect(r.status).toBe(503);
  });
});

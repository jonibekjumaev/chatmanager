import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { seedUser } from './seed';

// Needs a migrated database (TEST_OWNER_URL = owner, TEST_APP_URL = chatmanager_app, RLS applies).
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

run('users and memberships (RLS)', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let A: string;
  let B: string;
  let alice: string; // works in A only
  let bob: string; // works in B only
  let carol: string; // works in both

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-1';
    process.env.JWT_SECRET = 'x'.repeat(40);
    const { DbService } = await import('../src/db/db.service');
    owner = new Pool({ connectionString: ownerUrl });
    dbs = new DbService();
    await owner.query('truncate tenants, users cascade');
    A = (await owner.query(`insert into tenants(name, slug) values ('A', 'a') returning id`)).rows[0].id;
    B = (await owner.query(`insert into tenants(name, slug) values ('B', 'b') returning id`)).rows[0].id;
    alice = await seedUser(owner, A, 'alice', 'Alice', 'owner', 'h');
    bob = await seedUser(owner, B, 'bob', 'Bob', 'owner', 'h');
    carol = await seedUser(owner, A, 'carol', 'Carol', 'operator', 'h');
    await owner.query(`insert into memberships(tenant_id, user_id, role) values ($1,$2,'owner')`, [B, carol]);
  });

  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });

  const names = async (tenant: string, table: 'users' | 'memberships') =>
    dbs.withTenant(tenant, async (tx) => {
      const r = await tx.execute<{ name?: string; login?: string | null; role?: string }>(
        table === 'users' ? sql`select name from users order by name` : sql`select login, role from memberships order by login nulls last`,
      );
      return r.rows;
    });

  it('a shop sees only its own people', async () => {
    expect((await names(A, 'users')).map((u) => u.name)).toEqual(['Alice', 'Carol']);
    expect((await names(B, 'users')).map((u) => u.name)).toEqual(['Bob', 'Carol']);
  });

  it('a shop sees only its own memberships; one person can have a different role in each shop', async () => {
    expect((await names(A, 'memberships')).map((m) => m.role)).toEqual(['owner', 'operator']);
    expect((await names(B, 'memberships')).map((m) => m.role)).toEqual(['owner', 'owner']);
  });

  it('without a shop context nothing is visible', async () => {
    const r = await dbs.db.execute<{ n: number }>(sql`select (select count(*) from users)::int + (select count(*) from memberships)::int as n`);
    expect(r.rows[0].n).toBe(0);
  });

  it("a shop cannot create a membership in another shop", async () => {
    await expect(
      dbs.withTenant(A, (tx) => tx.execute(sql`insert into memberships(tenant_id, user_id, role) values (${B}, ${alice}, 'owner')`)),
    ).rejects.toThrow();
  });

  it('a shop cannot move someone else\'s membership to itself or read it by id', async () => {
    const r = await dbs.withTenant(A, (tx) => tx.execute(sql`update memberships set role = 'owner' where user_id = ${bob} returning id`));
    expect(r.rows).toHaveLength(0);
  });

  it('the app role cannot create or delete people (only the sign-up service will)', async () => {
    await expect(
      dbs.withTenant(A, (tx) => tx.execute(sql`insert into users(name, password_hash) values ('Eve', 'h')`)),
    ).rejects.toThrow();
    await expect(dbs.withTenant(A, (tx) => tx.execute(sql`delete from users where id = ${alice}`))).rejects.toThrow();
  });

  it('a phone number identifies one person, +998 format only', async () => {
    await owner.query(`update users set phone = '+998901234567' where id = $1`, [alice]);
    await expect(owner.query(`update users set phone = '+998901234567' where id = $1`, [bob])).rejects.toThrow(/users_phone_idx/);
    await expect(owner.query(`update users set phone = '901234567' where id = $1`, [bob])).rejects.toThrow(/users_phone_format/);
  });

  it('a person has at most one membership per shop; role and status are checked', async () => {
    await expect(owner.query(`insert into memberships(tenant_id, user_id, role) values ($1,$2,'operator')`, [A, alice])).rejects.toThrow(/memberships_tenant_user_uq/);
    await expect(owner.query(`update memberships set role = 'admin' where user_id = $1`, [alice])).rejects.toThrow(/memberships_role_check/);
    await expect(owner.query(`update memberships set status = 'gone' where user_id = $1`, [alice])).rejects.toThrow(/memberships_status_check/);
  });
});

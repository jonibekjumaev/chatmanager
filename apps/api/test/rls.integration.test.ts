import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import type { InboundMessage } from '@chatmanager/shared';

// Needs a migrated database. Skipped unless both URLs are set:
//   TEST_OWNER_URL  – table owner/superuser (seeds data, bypasses RLS)
//   TEST_APP_URL    – chatmanager_app (RLS applies)
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

run('tenant isolation (RLS)', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let ingest: import('../src/ingest/ingest.service').IngestService;
  let A: string;
  let B: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-1';
    process.env.JWT_SECRET = 'x'.repeat(40);
    const { DbService } = await import('../src/db/db.service');
    const { IngestService } = await import('../src/ingest/ingest.service');
    owner = new Pool({ connectionString: ownerUrl });
    dbs = new DbService();
    ingest = new IngestService(dbs, { publish: async () => undefined } as never);

    await owner.query('truncate tenants cascade');
    A = (await owner.query(`insert into tenants(name, slug) values ('A', 'a') returning id`)).rows[0].id;
    B = (await owner.query(`insert into tenants(name, slug) values ('B', 'b') returning id`)).rows[0].id;
    await owner.query(
      `insert into channel_connections(tenant_id, channel, connection_id) values ($1,'telegram','bcA'),($2,'telegram','bcB')`,
      [A, B],
    );
  });

  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });

  const msg = (connectionId: string, id: string): InboundMessage => ({
    channel: 'telegram',
    connectionId,
    externalChatId: '1',
    externalMessageId: id,
    from: { externalUserId: '1', name: 'Ali' },
    text: 'salom',
    sentAt: new Date(),
  });

  it('sees no rows when no tenant is set (fails closed)', async () => {
    const r = await dbs.db.execute(sql`select * from channel_connections`);
    expect(r.rows).toHaveLength(0);
  });

  it('sees only its own rows inside withTenant', async () => {
    const rows = await dbs.withTenant(A, (tx) =>
      tx.execute<{ tenant_id: string }>(sql`select tenant_id from channel_connections`),
    );
    expect(rows.rows.map((r) => r.tenant_id)).toEqual([A]);
  });

  it('cannot write a row for another tenant', async () => {
    await expect(
      dbs.withTenant(A, (tx) =>
        tx.execute(sql`insert into contacts(tenant_id, channel, external_user_id) values (${B}, 'telegram', 'x')`),
      ),
    ).rejects.toThrow();
  });

  it('does not leak the tenant setting after the transaction ends', async () => {
    await dbs.withTenant(A, async () => undefined);
    const r = await dbs.db.execute(sql`select * from channel_connections`);
    expect(r.rows).toHaveLength(0);
  });

  it('ingest saves a message once and is idempotent', async () => {
    const first = await ingest.ingest(msg('bcA', '100'));
    const second = await ingest.ingest(msg('bcA', '100'));
    expect(first.status).toBe('saved');
    expect(second.status).toBe('duplicate');
    const count = (await owner.query(`select count(*)::int c from messages where tenant_id=$1`, [A])).rows[0].c;
    expect(count).toBe(1);
    const conv = (await owner.query(`select unread_count, last_message_text from conversations where tenant_id=$1`, [A])).rows[0];
    expect(conv).toEqual({ unread_count: 1, last_message_text: 'salom' });
  });

  it('keeps the same external ids of two shops apart', async () => {
    await ingest.ingest(msg('bcB', '100'));
    const perTenant = (await owner.query(`select tenant_id, count(*)::int c from messages group by tenant_id`)).rows;
    expect(perTenant).toHaveLength(2);
  });

  it('ignores an unknown connection', async () => {
    expect((await ingest.ingest(msg('nope', '1'))).status).toBe('unknown_connection');
  });
});

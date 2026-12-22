/**
 * Manual onboarding of one shop (first clients are set up by hand, not self-serve).
 *
 *   MIGRATION_DATABASE_URL=... pnpm --filter @chatmanager/api provision -- \
 *     --slug termiz-tort --name "Termiz Tort" --login owner --password '...' \
 *     [--telegram-connection <business_connection_id>] [--owner-chat <telegram chat id>]
 *
 * Runs as the table owner (RLS does not apply to it), in one transaction.
 */
import { Pool } from 'pg';
import { hashPassword } from '../auth/password';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
function need(name: string): string {
  const v = arg(name);
  if (!v) throw new Error(`missing --${name}`);
  return v;
}

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
  const slug = need('slug');
  if (!/^[a-z0-9-]{2,64}$/.test(slug)) throw new Error('slug must be lowercase letters, digits, dashes');
  const password = need('password');
  if (password.length < 10) throw new Error('password must be at least 10 characters');

  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query('begin');
    const t = await client.query<{ id: string }>(
      `insert into tenants (name, slug, owner_telegram_chat_id) values ($1, $2, $3) returning id`,
      [need('name'), slug, arg('owner-chat') ?? null],
    );
    const tenantId = t.rows[0].id;
    await client.query(
      `insert into users (tenant_id, login, name, role, password_hash) values ($1, $2, $3, 'owner', $4)`,
      [tenantId, need('login'), arg('user-name') ?? need('name'), await hashPassword(password)],
    );
    // Start with a working agent config so the AI can answer from day one.
    await client.query(
      `insert into agent_configs (tenant_id, business_name) values ($1, $2)`,
      [tenantId, need('name')],
    );
    const connection = arg('telegram-connection');
    if (connection) {
      await client.query(
        `insert into channel_connections (tenant_id, channel, connection_id) values ($1, 'telegram', $2)`,
        [tenantId, connection],
      );
    }
    await client.query('commit');
    console.log(`created tenant ${slug} (${tenantId})`);
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

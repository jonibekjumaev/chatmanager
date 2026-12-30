/**
 * Manual onboarding of one shop (first clients are set up by hand, not self-serve).
 *
 *   MIGRATION_DATABASE_URL=... pnpm --filter @chatmanager/api provision -- \
 *     --slug termiz-tort --name "Termiz Tort" --login owner --password '...' \
 *     [--telegram-connection <business_connection_id>] [--owner-chat <telegram chat id>] \
 *     [--instagram-account <instagram account id>]   (access token from env INSTAGRAM_ACCESS_TOKEN, key SECRETS_KEY)
 *
 * Runs as the table owner (RLS does not apply to it), in one transaction.
 */
import { Pool } from 'pg';
import { hashPassword } from '../auth/password';
import { encryptSecret } from '../crypto/secrets';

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
    const u = await client.query<{ id: string }>(
      `insert into users (name, password_hash) values ($1, $2) returning id`,
      [arg('user-name') ?? need('name'), await hashPassword(password)],
    );
    await client.query(
      `insert into memberships (tenant_id, user_id, role, login) values ($1, $2, 'owner', $3)`,
      [tenantId, u.rows[0].id, need('login')],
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
    const igAccount = arg('instagram-account');
    if (igAccount) {
      // The token never goes on the command line (shell history): it comes from the environment.
      const token = process.env.INSTAGRAM_ACCESS_TOKEN;
      if (!token) throw new Error('INSTAGRAM_ACCESS_TOKEN is required with --instagram-account');
      await client.query(
        `insert into channel_connections (tenant_id, channel, connection_id, token_encrypted) values ($1, 'instagram', $2, $3)`,
        [tenantId, igAccount, encryptSecret(token, process.env.SECRETS_KEY)],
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

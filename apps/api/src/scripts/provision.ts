/**
 * Manual onboarding of one shop (first clients are set up by hand, not self-serve).
 *
 *   MIGRATION_DATABASE_URL=... pnpm --filter @chatmanager/api provision -- \
 *     --slug termiz-tort --name "Termiz Tort" --login owner --password '...' \
 *     [--phone +998901234567] [--telegram-connection <business_connection_id>] [--owner-chat <telegram chat id>] \
 *     [--instagram-account <instagram account id>]   (access token from env INSTAGRAM_ACCESS_TOKEN, key SECRETS_KEY)
 *
 * Runs as the table owner (RLS does not apply to it), in one transaction.
 */
import { Pool } from 'pg';
import { normalizePhone } from '../accounts/phone';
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
    // Same SQL function the website's sign-up uses: shop, owner, membership and AI settings together.
    const phone = arg('phone') ? normalizePhone(arg('phone')!) : null;
    if (arg('phone') && !phone) throw new Error('--phone must be a valid +998 number');
    const t = await client.query<{ tenant_id: string }>(
      `select * from create_shop($1, $2, $3, $4, $5, $6)`,
      [need('name'), slug, arg('user-name') ?? need('name'), phone, await hashPassword(password), need('login')],
    );
    const tenantId = t.rows[0].tenant_id;
    if (arg('owner-chat')) {
      await client.query(`update tenants set owner_telegram_chat_id = $1 where id = $2`, [arg('owner-chat'), tenantId]);
    }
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

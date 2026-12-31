/**
 * Mark a shop's plan by hand (no payment provider yet). Run by the platform owner, not by shops.
 *
 *   MIGRATION_DATABASE_URL=... pnpm --filter @chatmanager/api admin:plan -- status <slug>
 *   ... admin:plan -- paid <slug> <days> [basic|pro]   add paid days (starts from the end of the current paid period)
 *   ... admin:plan -- trial <slug> <days>              set the trial to end <days> from now
 *
 * Runs as the table owner (RLS does not apply to it). Prints what it changed.
 */
import { Pool } from 'pg';
import { normalizePlan, PLANS, subscriptionOf } from '../subscription/subscription';

const [cmd, slug, daysArg, planArg] = process.argv.slice(2).filter((a) => a !== '--');

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}
const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '—');

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) fail('MIGRATION_DATABASE_URL is required');
  if (!cmd || !['status', 'paid', 'trial'].includes(cmd) || !slug) {
    fail('usage: admin:plan -- status <slug> | paid <slug> <days> [basic|pro] | trial <slug> <days>');
  }
  const days = Number(daysArg);
  if (cmd !== 'status' && (!Number.isInteger(days) || days < 1 || days > 3650)) fail('<days> must be a whole number from 1 to 3650');
  if (planArg && !PLANS.includes(planArg as never)) fail(`plan must be one of: ${PLANS.filter((p) => p !== 'trial').join(', ')}`);
  if (planArg === 'trial') fail('use the "trial" command to change a trial');

  const pool = new Pool({ connectionString: url });
  try {
    const found = await pool.query('select id, name, plan, trial_ends_at, paid_until from tenants where slug = $1', [slug]);
    const t = found.rows[0];
    if (!t) fail(`no shop with slug "${slug}"`);

    if (cmd === 'paid') {
      // Paying early extends the running period instead of losing the days left.
      const base = t.paid_until && t.paid_until > new Date() ? new Date(t.paid_until) : new Date();
      const until = new Date(base.getTime() + days * 24 * 3600_000);
      const plan = planArg ?? (normalizePlan(t.plan) === 'trial' ? 'basic' : t.plan);
      await pool.query('update tenants set plan = $1, paid_until = $2 where id = $3', [plan, until, t.id]);
    } else if (cmd === 'trial') {
      await pool.query(`update tenants set plan = 'trial', trial_ends_at = now() + make_interval(days => $1) where id = $2`, [days, t.id]);
    }
    const [now] = (await pool.query('select name, plan, trial_ends_at, paid_until from tenants where id = $1', [t.id])).rows;
    const s = subscriptionOf({ plan: now.plan, trialEndsAt: now.trial_ends_at, paidUntil: now.paid_until });
    console.log(`${now.name} (${slug}): plan=${s.plan}, ${s.state}, ${s.active ? `${s.daysLeft} days left` : 'AI is OFF'}, ends ${fmt(s.endsAt)}`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

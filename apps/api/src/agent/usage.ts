import { sql } from 'drizzle-orm';
import { loadEnv } from '../config/env';
import { Db } from '../db/db.service';
import { tenants } from '../db/schema';
import { eq } from 'drizzle-orm';
import { normalizePlan, planTokenLimit } from '../subscription/subscription';

export interface MonthlyUsage {
  /** First day of the (UTC) month, YYYY-MM. */
  month: string;
  used: number;
  /** 0 = unlimited. */
  limit: number;
}

/**
 * AI tokens (input + output) spent by this shop in the current UTC month, from the usage that is
 * stored with every AI reply. Cache tokens are not counted: they are what makes replies cheap.
 * The limit is the shop's own override, else the plan's budget.
 */
export async function monthlyUsage(tx: Db, tenantId: string, now = new Date()): Promise<MonthlyUsage> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const res = await tx.execute<{ used: string | null }>(sql`
    select coalesce(sum(coalesce((usage->>'inputTokens')::bigint, 0) + coalesce((usage->>'outputTokens')::bigint, 0)), 0) as used
    from messages
    where sent_by = 'ai' and usage is not null and created_at >= ${start.toISOString()}::timestamptz`);
  const [t] = await tx
    .select({ limit: tenants.monthlyTokenLimit, plan: tenants.plan })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return {
    month: start.toISOString().slice(0, 7),
    used: Number(res.rows[0]?.used ?? 0),
    // the shop's own override wins, else the plan's budget
    limit: t?.limit ?? planTokenLimit(normalizePlan(t?.plan ?? 'trial'), loadEnv().AI_MONTHLY_TOKEN_LIMIT),
  };
}

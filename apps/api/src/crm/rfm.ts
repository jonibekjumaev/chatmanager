import { sql } from 'drizzle-orm';

/**
 * Customer segments from completed orders (RFM: recency, frequency, money). Plain rules instead of
 * quintile scores: a small shop has too few customers for percentiles, and "who is at risk" must
 * be explainable to its owner. Tune the numbers here; the labels live in the dashboard.
 */
export const SEGMENTS = ['champions', 'loyal', 'new', 'one_time', 'at_risk', 'lost'] as const;
export type Segment = (typeof SEGMENTS)[number];
/** Customers with no completed order yet (leads, people who only chatted). */
export const NO_ORDERS = 'none' as const;
export type SegmentFilter = Segment | typeof NO_ORDERS;

export const RFM = {
  /** 3+ orders and the last one within this many days. */
  championsDays: 45,
  /** 2+ orders and the last one within this many days. */
  loyalDays: 90,
  /** A first order within this many days is a "new" customer. */
  newDays: 30,
  /** Nothing bought for longer than this: lost. */
  lostDays: 180,
} as const;

/**
 * SQL expression for the segment, given the order count `f` and days since the last order `r`.
 * Order of the branches matters: the first match wins.
 */
export function segmentCase(f = sql.raw('f'), r = sql.raw('r')) {
  return sql`case
    when ${f} = 0 then null
    when ${r} > ${RFM.lostDays} then 'lost'
    when ${f} >= 3 and ${r} <= ${RFM.championsDays} then 'champions'
    when ${f} >= 2 and ${r} <= ${RFM.loyalDays} then 'loyal'
    when ${f} = 1 and ${r} <= ${RFM.newDays} then 'new'
    when ${f} >= 2 then 'at_risk'
    else 'one_time' end`;
}

/**
 * One row per customer with the numbers behind the segment. Must run inside withTenant (RLS
 * limits `contacts` and `orders` to the shop).
 */
export const customerStats = sql`
  select c.id, c.name, c.phone, c.channel, c.notes, c.created_at,
         c.marketing_opt_in, (c.bot_chat_id is not null) as has_bot,
         count(o.id) filter (where o.status = 'done')::int as f,
         coalesce(sum(o.amount) filter (where o.status = 'done'), 0)::bigint as m,
         max(o.ordered_at) filter (where o.status = 'done') as last_at,
         coalesce(floor(extract(epoch from (now() - max(o.ordered_at) filter (where o.status = 'done'))) / 86400), 0)::int as r
  from contacts c left join orders o on o.contact_id = c.id
  group by c.id`;

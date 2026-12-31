import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { periodFor } from './period';

export const DEMAND_LIMIT = 20;

export interface DemandProduct {
  id: string;
  name: string;
  isAvailable: boolean;
  /** Distinct conversations in which a customer asked about it. */
  asked: number;
  /** Leads for this product from those conversations. */
  leads: number;
  /** Completed orders made from those leads. */
  orders: number;
}
export interface DemandMissing { query: string; asked: number; lastAt: string }
export interface DemandReport {
  days: number;
  since: string;
  /** The funnel over all conversations that asked about a catalog product. */
  funnel: { asked: number; leads: number; orders: number };
  top: DemandProduct[];
  /** Searches that found nothing: what customers want and the shop does not list. */
  missing: DemandMissing[];
  /** Products that are out of stock now but customers keep asking for. */
  soldOut: DemandProduct[];
}

/**
 * Demand analytics (pilot item 5). Everything counts DISTINCT (conversation, product) pairs:
 * one customer who asks about the same cake five times is one request, not five.
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly dbs: DbService) {}

  async demand(tenantId: string, days: number, from?: Date): Promise<DemandReport> {
    const since = from ?? periodFor(days).since;
    return this.dbs.withTenant(tenantId, async (tx) => {
      const topRows = await tx.execute<{
        id: string; name: string; is_available: boolean; asked: number; leads: number; orders: number;
      }>(sql`
        with asked as (
          select distinct conversation_id, product_id from product_interest_events
          where matched and product_id is not null and conversation_id is not null and created_at >= ${since}
        )
        select p.id, p.name, p.is_available,
          count(*)::int as asked,
          count(distinct l.id)::int as leads,
          count(distinct o.id) filter (where o.status = 'done')::int as orders
        from asked a
        join products p on p.id = a.product_id
        left join leads l on l.conversation_id = a.conversation_id and l.product_id = a.product_id
        left join orders o on o.lead_id = l.id
        group by p.id, p.name, p.is_available
        order by asked desc, p.name
        limit 200`);
      const products: DemandProduct[] = topRows.rows.map((r) => ({
        id: r.id, name: r.name, isAvailable: r.is_available, asked: r.asked, leads: r.leads, orders: r.orders,
      }));

      const funnelRows = await tx.execute<{ asked: number; leads: number; orders: number }>(sql`
        with convs as (
          select distinct conversation_id from product_interest_events
          where matched and conversation_id is not null and created_at >= ${since}
        )
        select count(*)::int as asked,
          count(*) filter (where exists (select 1 from leads l where l.conversation_id = c.conversation_id))::int as leads,
          count(*) filter (where exists (
            select 1 from leads l join orders o on o.lead_id = l.id
            where l.conversation_id = c.conversation_id and o.status = 'done'))::int as orders
        from convs c`);

      const missingRows = await tx.execute<{ query: string; asked: number; last_at: Date }>(sql`
        select min(query) as query, count(distinct conversation_id)::int as asked, max(created_at) as last_at
        from product_interest_events
        where not matched and created_at >= ${since}
        group by lower(trim(query))
        order by asked desc, last_at desc
        limit ${DEMAND_LIMIT}`);

      return {
        days,
        since: since.toISOString(),
        funnel: funnelRows.rows[0] ?? { asked: 0, leads: 0, orders: 0 },
        top: products.slice(0, DEMAND_LIMIT),
        missing: missingRows.rows.map((r) => ({ query: r.query, asked: r.asked, lastAt: new Date(r.last_at).toISOString() })),
        soldOut: products.filter((p) => !p.isAvailable).slice(0, DEMAND_LIMIT),
      };
    });
  }
}

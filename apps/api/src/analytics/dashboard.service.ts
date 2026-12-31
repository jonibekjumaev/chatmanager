import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { AnalyticsService } from './analytics.service';
import { parseWorkingHours, periodFor, TASHKENT_OFFSET_H } from './period';

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : null);

export interface DashboardSummary {
  days: number;
  since: string;
  leads: { count: number; previous: number };
  conversations: { count: number; previous: number };
  /** Of conversations where the customer wrote: how many ended without a handoff and without the owner stepping in. */
  aiResolved: { count: number; of: number; percent: number | null };
  /** Messages the customer sent outside the shop's working hours; configured=false when no clear "9-18" is set. */
  afterHours: { configured: boolean; messages: number; conversations: number; hours: string | null };
  orders: { count: number; previous: number; revenue: number; leadConversionPercent: number | null };
  /** Share of chats that became a lead, for chats the AI handled alone vs chats a person joined. */
  leadRate: { ai: { chats: number; leads: number; percent: number | null }; human: { chats: number; leads: number; percent: number | null } };
  byDay: { date: string; telegram: number; instagram: number }[];
  topProducts: { id: string; name: string; isAvailable: boolean; asked: number; leads: number; orders: number }[];
  missing: { query: string; asked: number }[];
  soldOut: { id: string; name: string; asked: number }[];
  newLeads: { id: string; name: string; phone: string; product: string | null; createdAt: string }[];
  recent: { id: string; channel: string; mode: string; name: string | null; lastMessageText: string | null; lastMessageAt: string | null; handoffReason: string | null }[];
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly dbs: DbService,
    private readonly analytics: AnalyticsService,
  ) {}

  async summary(tenantId: string, days: number): Promise<DashboardSummary> {
    const { since, previous } = periodFor(days);
    const demand = await this.analytics.demand(tenantId, days, since);
    return this.dbs.withTenant(tenantId, async (tx) => {
      const one = async <T>(q: ReturnType<typeof sql>) => (await tx.execute<T & Record<string, unknown>>(q)).rows;

      const [lead] = await one<{ cur: number; prev: number }>(sql`
        select count(*) filter (where created_at >= ${since})::int as cur,
               count(*) filter (where created_at >= ${previous} and created_at < ${since})::int as prev
        from leads where created_at >= ${previous}`);
      const [conv] = await one<{ cur: number; prev: number }>(sql`
        select count(distinct conversation_id) filter (where created_at >= ${since})::int as cur,
               count(distinct conversation_id) filter (where created_at < ${since})::int as prev
        from messages where direction = 'in' and created_at >= ${previous}`);

      // A person "joined" a chat by writing in it (dashboard or phone) or by taking it over after a handoff.
      const [ai] = await one<{ total: number; resolved: number; ai_chats: number; ai_leads: number; human_chats: number; human_leads: number }>(sql`
        with active as (
          select c.id, c.handoff_at,
            exists (select 1 from messages m where m.conversation_id = c.id and m.direction = 'out'
                    and m.sent_by = 'agent' and m.created_at >= ${since}) as human_msg
          from conversations c
          where exists (select 1 from messages m where m.conversation_id = c.id and m.direction = 'in' and m.created_at >= ${since})
        ), flagged as (
          select a.id,
            (a.human_msg or (a.handoff_at is not null and a.handoff_at >= ${since})) as human,
            exists (select 1 from leads l where l.conversation_id = a.id) as has_lead
          from active a
        )
        select count(*)::int as total,
          count(*) filter (where not human)::int as resolved,
          count(*) filter (where not human)::int as ai_chats,
          count(*) filter (where not human and has_lead)::int as ai_leads,
          count(*) filter (where human)::int as human_chats,
          count(*) filter (where human and has_lead)::int as human_leads
        from flagged`);

      const hours = parseWorkingHours(
        (await one<{ w: unknown }>(sql`select working_hours as w from agent_configs limit 1`))[0]?.w,
      );
      let afterHours = { configured: false, messages: 0, conversations: 0, hours: null as string | null };
      if (hours) {
        const [r] = await one<{ messages: number; conversations: number }>(sql`
          select count(*)::int as messages, count(distinct conversation_id)::int as conversations
          from messages
          where direction = 'in' and created_at >= ${since}
            and extract(hour from created_at at time zone 'UTC' + make_interval(hours => ${TASHKENT_OFFSET_H})) not between ${hours.start} and ${hours.end - 1}`);
        afterHours = { configured: true, messages: r.messages, conversations: r.conversations, hours: `${hours.start}:00–${hours.end}:00` };
      }

      const [ord] = await one<{ cur: number; prev: number; revenue: string | null }>(sql`
        select count(*) filter (where ordered_at >= ${since})::int as cur,
               count(*) filter (where ordered_at < ${since})::int as prev,
               coalesce(sum(amount) filter (where ordered_at >= ${since}), 0) as revenue
        from orders where status = 'done' and ordered_at >= ${previous}`);
      const [conv2] = await one<{ won: number }>(sql`
        select count(*)::int as won from leads l
        where l.created_at >= ${since} and exists (select 1 from orders o where o.lead_id = l.id and o.status = 'done')`);

      const byDayRows = await one<{ day: string; channel: string; n: number }>(sql`
        select to_char(m.created_at at time zone 'UTC' + make_interval(hours => ${TASHKENT_OFFSET_H}), 'YYYY-MM-DD') as day,
               m.channel, count(distinct m.conversation_id)::int as n
        from messages m where m.direction = 'in' and m.created_at >= ${since}
        group by 1, 2`);
      const byDay: DashboardSummary['byDay'] = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(since.getTime() + (days - 1 - i) * 24 * 3600_000 + TASHKENT_OFFSET_H * 3600_000);
        byDay.push({ date: d.toISOString().slice(0, 10), telegram: 0, instagram: 0 });
      }
      for (const r of byDayRows) {
        const slot = byDay.find((d) => d.date === r.day);
        if (slot && (r.channel === 'telegram' || r.channel === 'instagram')) slot[r.channel] = r.n;
      }

      const newLeads = await one<{ id: string; name: string; phone: string; product: string | null; created_at: Date }>(sql`
        select l.id, l.name, l.phone, p.name as product, l.created_at
        from leads l left join products p on p.id = l.product_id
        where l.status = 'new' order by l.created_at desc limit 5`);
      const recent = await one<{ id: string; channel: string; mode: string; name: string | null; last_message_text: string | null; last_message_at: Date | null; handoff_reason: string | null }>(sql`
        select c.id, c.channel, c.mode, ct.name, c.last_message_text, c.last_message_at, c.handoff_reason
        from conversations c join contacts ct on ct.id = c.contact_id
        order by c.last_message_at desc nulls last limit 8`);

      return {
        days,
        since: since.toISOString(),
        leads: { count: lead.cur, previous: lead.prev },
        conversations: { count: conv.cur, previous: conv.prev },
        aiResolved: { count: ai.resolved, of: ai.total, percent: pct(ai.resolved, ai.total) },
        afterHours,
        orders: { count: ord.cur, previous: ord.prev, revenue: Number(ord.revenue ?? 0), leadConversionPercent: pct(conv2.won, lead.cur) },
        leadRate: {
          ai: { chats: ai.ai_chats, leads: ai.ai_leads, percent: pct(ai.ai_leads, ai.ai_chats) },
          human: { chats: ai.human_chats, leads: ai.human_leads, percent: pct(ai.human_leads, ai.human_chats) },
        },
        byDay,
        topProducts: demand.top.slice(0, 5),
        missing: demand.missing.slice(0, 5).map((m) => ({ query: m.query, asked: m.asked })),
        soldOut: demand.soldOut.slice(0, 5).map((p) => ({ id: p.id, name: p.name, asked: p.asked })),
        newLeads: newLeads.map((l) => ({ id: l.id, name: l.name, phone: l.phone, product: l.product, createdAt: new Date(l.created_at).toISOString() })),
        recent: recent.map((c) => ({
          id: c.id, channel: c.channel, mode: c.mode, name: c.name, lastMessageText: c.last_message_text,
          lastMessageAt: c.last_message_at ? new Date(c.last_message_at).toISOString() : null, handoffReason: c.handoff_reason,
        })),
      };
    });
  }
}

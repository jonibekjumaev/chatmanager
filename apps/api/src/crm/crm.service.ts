import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { contacts, leads, orders } from '../db/schema';
import { normalizeUzPhone } from '../leads/phone';
import { customerStats, NO_ORDERS, SegmentFilter, segmentCase, SEGMENTS } from './rfm';

export type OrderStatus = 'new' | 'done' | 'cancelled';
export interface OrderInput {
  amount: number;
  status?: OrderStatus;
  orderedAt?: Date;
  note?: string | null;
}

const MAX_AMOUNT = 1_000_000_000_000; // 1 trillion so'm: far above any real order, far below bigint

type Stat = {
  id: string; name: string | null; phone: string | null; channel: string; notes: string | null; created_at: Date;
  marketing_opt_in: boolean; has_bot: boolean; f: number; m: string | number; last_at: Date | null; segment: string | null;
};
const toCustomer = (r: Stat) => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  channel: r.channel,
  notes: r.notes,
  createdAt: new Date(r.created_at).toISOString(),
  orders: r.f,
  totalSpent: Number(r.m),
  lastOrderAt: r.last_at ? new Date(r.last_at).toISOString() : null,
  segment: r.segment,
  marketingOptIn: r.marketing_opt_in,
  canReceiveCampaigns: r.marketing_opt_in && r.has_bot,
});
type OrderRow = typeof orders.$inferSelect;
const toOrder = (o: OrderRow) => ({
  id: o.id,
  contactId: o.contactId,
  leadId: o.leadId,
  amount: o.amount,
  status: o.status,
  orderedAt: o.orderedAt.toISOString(),
  note: o.note,
});

@Injectable()
export class CrmService {
  constructor(private readonly dbs: DbService) {}

  async listCustomers(
    tenantId: string,
    q: { search?: string; segment?: SegmentFilter; limit: number; offset: number },
  ) {
    const like = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = [
      like ? sql`(name ilike ${like} or phone ilike ${like})` : null,
      q.segment === NO_ORDERS ? sql`segment is null` : q.segment ? sql`segment = ${q.segment}` : null,
    ].filter(Boolean);
    const whereSql = where.length ? sql`where ${sql.join(where as never[], sql` and `)}` : sql``;
    const base = sql`(select s.*, ${segmentCase()} as segment from (${customerStats}) s) t`;

    return this.dbs.withTenant(tenantId, async (tx) => {
      const total = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${base} ${whereSql}`);
      const rows = await tx.execute<Stat>(sql`
        select * from ${base} ${whereSql}
        order by last_at desc nulls last, created_at desc, id
        limit ${q.limit} offset ${q.offset}`);
      return { items: rows.rows.map(toCustomer), total: total.rows[0]?.n ?? 0 };
    });
  }

  async getCustomer(tenantId: string, id: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const rows = await tx.execute<Stat>(
        sql`select * from (select s.*, ${segmentCase()} as segment from (${customerStats}) s) t where id = ${id}`,
      );
      if (!rows.rows[0]) throw new NotFoundException('Customer not found');
      const list = await tx.select().from(orders).where(eq(orders.contactId, id)).orderBy(desc(orders.orderedAt)).limit(100);
      return { ...toCustomer(rows.rows[0]), orderList: list.map(toOrder) };
    });
  }

  async updateCustomer(tenantId: string, id: string, patch: { name?: string | null; phone?: string | null; notes?: string | null }) {
    let phone: string | null | undefined = undefined;
    if (patch.phone !== undefined) {
      phone = patch.phone === null || patch.phone.trim() === '' ? null : normalizeUzPhone(patch.phone);
      if (phone === null && patch.phone && patch.phone.trim() !== '') throw new BadRequestException('Invalid Uzbek phone number');
    }
    const set = {
      ...(patch.name !== undefined ? { name: patch.name?.trim() || null } : {}),
      ...(phone !== undefined ? { phone } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes?.trim() || null } : {}),
    };
    if (Object.keys(set).length === 0) return this.getCustomer(tenantId, id);
    const r = await this.dbs.withTenant(tenantId, (tx) => tx.update(contacts).set(set).where(eq(contacts.id, id)).returning({ id: contacts.id }));
    if (r.length === 0) throw new NotFoundException('Customer not found');
    return this.getCustomer(tenantId, id);
  }

  /** How many customers are in each segment, and how many of them a campaign could reach. */
  async segmentSummary(tenantId: string) {
    const res = await this.dbs.withTenant(tenantId, (tx) =>
      tx.execute<{ segment: string | null; n: number; reachable: number }>(sql`
        select segment, count(*)::int as n,
               count(*) filter (where marketing_opt_in and has_bot)::int as reachable
        from (select s.*, ${segmentCase()} as segment from (${customerStats}) s) t
        group by segment`),
    );
    const by = new Map(res.rows.map((r) => [r.segment ?? NO_ORDERS, r]));
    return [...SEGMENTS, NO_ORDERS].map((key) => ({
      key,
      customers: by.get(key)?.n ?? 0,
      reachable: by.get(key)?.reachable ?? 0,
    }));
  }

  // ---- orders ----

  private check(i: Partial<OrderInput>) {
    if (i.amount !== undefined && (!Number.isInteger(i.amount) || i.amount < 0 || i.amount > MAX_AMOUNT)) {
      throw new BadRequestException('amount must be a whole number of so‘m, 0 or more');
    }
  }

  async addOrder(tenantId: string, contactId: string, i: OrderInput) {
    this.check(i);
    return this.dbs.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId));
      if (!c) throw new NotFoundException('Customer not found');
      const [o] = await tx
        .insert(orders)
        .values({
          tenantId,
          contactId,
          amount: i.amount,
          status: i.status ?? 'done',
          orderedAt: i.orderedAt ?? new Date(),
          note: i.note?.trim() || null,
        })
        .returning();
      return toOrder(o);
    });
  }

  async updateOrder(tenantId: string, id: string, i: Partial<OrderInput>) {
    this.check(i);
    const set = {
      ...(i.amount !== undefined ? { amount: i.amount } : {}),
      ...(i.status !== undefined ? { status: i.status } : {}),
      ...(i.orderedAt !== undefined ? { orderedAt: i.orderedAt } : {}),
      ...(i.note !== undefined ? { note: i.note?.trim() || null } : {}),
    };
    if (Object.keys(set).length === 0) throw new BadRequestException('Nothing to change');
    const [o] = await this.dbs.withTenant(tenantId, (tx) => tx.update(orders).set(set).where(eq(orders.id, id)).returning());
    if (!o) throw new NotFoundException('Order not found');
    return toOrder(o);
  }

  async deleteOrder(tenantId: string, id: string) {
    const r = await this.dbs.withTenant(tenantId, (tx) => tx.delete(orders).where(eq(orders.id, id)).returning({ id: orders.id }));
    if (r.length === 0) throw new NotFoundException('Order not found');
  }

  /**
   * A lead became a sale: record the order for its customer and mark the lead won, together.
   * Doing it twice returns the same order (one order per lead).
   */
  async convertLead(tenantId: string, leadId: string, i: { amount: number; note?: string | null }) {
    this.check(i);
    return this.dbs.withTenant(tenantId, async (tx) => {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update');
      if (!lead) throw new NotFoundException('Lead not found');
      const [existing] = await tx.select().from(orders).where(eq(orders.leadId, leadId));
      if (existing) return { order: toOrder(existing), created: false };

      let contactId = lead.contactId;
      if (!contactId) {
        // A lead typed in by hand has no chat. Find the customer by phone, or create one.
        const [byPhone] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.phone, lead.phone)));
        contactId =
          byPhone?.id ??
          (
            await tx
              .insert(contacts)
              .values({ tenantId, channel: 'manual', externalUserId: `lead:${lead.id}`, name: lead.name, phone: lead.phone })
              .returning({ id: contacts.id })
          )[0].id;
      }
      // The lead's phone is the best number we have for the customer.
      await tx.update(contacts).set({ phone: lead.phone }).where(and(eq(contacts.id, contactId), sql`${contacts.phone} is null`));
      const [o] = await tx
        .insert(orders)
        .values({ tenantId, contactId, leadId, amount: i.amount, status: 'done', note: i.note?.trim() || lead.note })
        .returning();
      await tx.update(leads).set({ status: 'won' }).where(eq(leads.id, leadId));
      return { order: toOrder(o), created: true };
    });
  }
}


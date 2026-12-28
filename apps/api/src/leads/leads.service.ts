import { Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { leads } from '../db/schema';
import { EventsService } from '../events/events.service';
import { toLeadDto } from './dto';

export type LeadStatus = 'new' | 'contacted' | 'won' | 'lost';

@Injectable()
export class LeadsService {
  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
  ) {}

  /** Newest first. `cursor` is the seq of the last lead of the previous page. */
  async list(tenantId: string, q: { limit: number; cursor?: number; status?: LeadStatus }) {
    const rows = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(leads)
        .where(and(q.status ? eq(leads.status, q.status) : undefined, q.cursor ? lt(leads.seq, q.cursor) : undefined))
        .orderBy(desc(leads.seq))
        .limit(q.limit + 1),
    );
    const page = rows.slice(0, q.limit);
    return {
      items: page.map(toLeadDto),
      nextCursor: rows.length > q.limit ? String(page[page.length - 1].seq) : null,
    };
  }

  async get(tenantId: string, id: string) {
    const [l] = await this.dbs.withTenant(tenantId, (tx) => tx.select().from(leads).where(eq(leads.id, id)));
    if (!l) throw new NotFoundException('Lead not found');
    return toLeadDto(l);
  }

  async update(tenantId: string, id: string, patch: { status?: LeadStatus; note?: string | null }) {
    const [l] = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .update(leads)
        .set({
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.note !== undefined ? { note: patch.note } : {}),
        })
        .where(eq(leads.id, id))
        .returning(),
    );
    if (!l) throw new NotFoundException('Lead not found');
    const dto = toLeadDto(l);
    await this.events.publish(tenantId, { name: 'lead:updated', data: { lead: dto } });
    return dto;
  }
}

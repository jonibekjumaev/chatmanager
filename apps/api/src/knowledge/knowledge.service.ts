import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { desc, eq, sql } from 'drizzle-orm';
import { keywords } from '../catalog/search.service';
import { DbService } from '../db/db.service';
import { knowledgeItems } from '../db/schema';

export const KNOWLEDGE_LIMITS = { title: 120, content: 1500, perShop: 100 } as const;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

type Row = typeof knowledgeItems.$inferSelect;
export interface KnowledgeDto {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
}
const toDto = (r: Row): KnowledgeDto => ({ id: r.id, title: r.title, content: r.content, updatedAt: r.updatedAt.toISOString() });

@Injectable()
export class KnowledgeService {
  constructor(private readonly dbs: DbService) {}

  async list(tenantId: string): Promise<KnowledgeDto[]> {
    const rows = await this.dbs.withTenant(tenantId, (tx) =>
      tx.select().from(knowledgeItems).orderBy(desc(knowledgeItems.updatedAt)).limit(KNOWLEDGE_LIMITS.perShop),
    );
    return rows.map(toDto);
  }

  async create(tenantId: string, input: { title: string; content: string }): Promise<KnowledgeDto> {
    return this.dbs.withTenant(tenantId, async (tx) => {
      // One lock per shop so two parallel creates cannot both slip under the limit.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'knowledge:' + tenantId}))`);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(knowledgeItems);
      if (n >= KNOWLEDGE_LIMITS.perShop) {
        throw new UnprocessableEntityException(`At most ${KNOWLEDGE_LIMITS.perShop} entries. Merge or delete some first.`);
      }
      const [r] = await tx.insert(knowledgeItems).values({ tenantId, ...input }).returning();
      return toDto(r);
    });
  }

  async update(tenantId: string, id: string, input: { title: string; content: string }): Promise<KnowledgeDto> {
    const [r] = await this.dbs.withTenant(tenantId, (tx) =>
      tx.update(knowledgeItems).set({ ...input, updatedAt: new Date() }).where(eq(knowledgeItems.id, id)).returning(),
    );
    if (!r) throw new NotFoundException('Entry not found');
    return toDto(r);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    const r = await this.dbs.withTenant(tenantId, (tx) =>
      tx.delete(knowledgeItems).where(eq(knowledgeItems.id, id)).returning({ id: knowledgeItems.id }),
    );
    if (r.length === 0) throw new NotFoundException('Entry not found');
  }

  /**
   * Best matches for a customer's question, for the AI. A title hit counts three times a content
   * hit. With no usable keywords (a very short question) nothing is returned rather than everything.
   */
  async search(tenantId: string, query: string, limit = 3): Promise<KnowledgeDto[]> {
    const terms = keywords(query);
    if (terms.length === 0) return [];
    const rows = await this.dbs.withTenant(tenantId, (tx) => {
      const hit = (t: string) => {
        const like = `%${escapeLike(t)}%`;
        return sql`((case when ${knowledgeItems.title} ilike ${like} then 3 else 0 end) + (case when ${knowledgeItems.content} ilike ${like} then 1 else 0 end))`;
      };
      const score = sql.join(terms.map(hit), sql` + `);
      return tx
        .select()
        .from(knowledgeItems)
        .where(sql`(${score}) > 0`)
        .orderBy(sql`(${score}) desc`, desc(knowledgeItems.updatedAt))
        .limit(limit);
    });
    return rows.map(toDto);
  }
}

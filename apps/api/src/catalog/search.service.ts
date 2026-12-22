import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, cosineDistance, eq, isNotNull, sql, SQL } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { products } from '../db/schema';
import { EMBEDDING_CLIENT, EmbeddingClient } from './embedding/embedding.client';

export interface ProductSearchArgs {
  query: string;
  maxPrice?: number;
  category?: string;
  excludeAllergens?: string[];
}
export type ProductRow = typeof products.$inferSelect;

const CANDIDATES = 20;
const RRF_K = 60;
/**
 * Cosine distance above which a semantic hit is treated as unrelated.
 * A starting guess: tune it on a real shop's catalog and real customer questions.
 */
export const MAX_VECTOR_DISTANCE = 0.65;

/** Lowercase keywords of 2+ letters/digits; works for Latin and Cyrillic. */
export function keywords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 6);
}
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Product search for the AI: keyword match always, plus semantic (embedding) match when
 * embeddings are enabled, merged with reciprocal rank fusion. If the embeddings provider
 * fails, search quietly degrades to keywords instead of failing the customer's question.
 */
@Injectable()
export class ProductSearchService {
  private readonly log = new Logger(ProductSearchService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(EMBEDDING_CLIENT) private readonly embedder: EmbeddingClient | null,
  ) {}

  async search(tenantId: string, args: ProductSearchArgs, limit = 5): Promise<ProductRow[]> {
    const terms = keywords(args.query);
    const filters = this.filters(args);

    const vector = await this.queryVector(args.query);

    const [keywordHits, vectorHits] = await this.dbs.withTenant(tenantId, async (tx) => {
      const match = (t: string) => {
        const like = `%${escapeLike(t)}%`;
        return sql`(case when (${products.name} ilike ${like} or ${products.category} ilike ${like} or ${products.description} ilike ${like} or coalesce(array_to_string(${products.tags}, ' '), '') ilike ${like}) then 1 else 0 end)`;
      };
      const score = terms.length ? sql.join(terms.map(match), sql` + `) : sql`0`;

      const kw = await tx
        .select()
        .from(products)
        .where(and(terms.length ? sql`(${score}) > 0` : undefined, ...filters))
        // (A constant like "order by 0" would be read by PostgreSQL as a column position.)
        .orderBy(...(terms.length ? [sql`(${score}) desc`] : []), products.name)
        .limit(CANDIDATES);

      const vec = vector
        ? await tx
            .select({ p: products, dist: sql<number>`${cosineDistance(products.embedding, vector)}` })
            .from(products)
            .where(
              and(
                isNotNull(products.embedding),
                eq(products.embeddingModel, this.embedder!.model),
                sql`${cosineDistance(products.embedding, vector)} < ${MAX_VECTOR_DISTANCE}`,
                ...filters,
              ),
            )
            .orderBy(sql`${cosineDistance(products.embedding, vector)}`)
            .limit(CANDIDATES)
        : [];
      return [kw, vec.map((r) => r.p)] as const;
    });

    // No usable query words and no vector: list products (filters only), available first.
    const fused = new Map<string, { p: ProductRow; score: number }>();
    for (const list of [keywordHits, vectorHits]) {
      list.forEach((p, rank) => {
        const cur = fused.get(p.id) ?? { p, score: 0 };
        cur.score += 1 / (RRF_K + rank);
        fused.set(p.id, cur);
      });
    }
    return [...fused.values()]
      .sort((a, b) => Number(b.p.isAvailable) - Number(a.p.isAvailable) || b.score - a.score || a.p.name.localeCompare(b.p.name))
      .slice(0, limit)
      .map((x) => x.p);
  }

  private filters(a: ProductSearchArgs): SQL[] {
    const out: SQL[] = [];
    if (a.maxPrice !== undefined) out.push(sql`${products.price} <= ${a.maxPrice}`);
    if (a.category) out.push(sql`${products.category} ilike ${escapeLike(a.category)}`);
    if (a.excludeAllergens?.length) {
      const arr = sql`array[${sql.join(a.excludeAllergens.map((v) => sql`${v.toLowerCase()}`), sql`, `)}]::text[]`;
      // Products that do not state allergens (null) stay in: "unknown" is not "contains".
      out.push(sql`not (lower(coalesce(${products.allergens}, '{}'::text[])::text)::text[] && ${arr})`);
    }
    return out;
  }

  private async queryVector(query: string): Promise<number[] | null> {
    if (!this.embedder || keywords(query).length === 0) return null;
    try {
      return (await this.embedder.embed([query], 'query'))[0];
    } catch (e) {
      this.log.warn(`semantic search unavailable, using keywords only: ${(e as Error).message}`);
      return null;
    }
  }
}

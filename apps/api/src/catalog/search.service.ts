import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, AnyColumn, cosineDistance, eq, isNotNull, sql, SQL } from 'drizzle-orm';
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

/**
 * Question words that say nothing about WHICH product is wanted (Uzbek/Russian/English).
 * "Nima maxsulot sotiladi?" has only these words, so it means "show me the catalog".
 */
const GENERIC = new Set([
  'nima', 'nimalar', 'nimani', 'qanday', 'qanaqa', 'qaysi', 'bormi', 'bor', 'bormi', 'kerak', 'kerakli', 'menga', 'bizga', 'senda', 'sizda',
  'mahsulot', 'mahsulotlar', 'mahsulotlaringiz', 'maxsulot', 'maxsulotlar', 'maxsulotlaringiz', 'mahsulotingiz', 'maxsulotingiz',
  'tovar', 'tovarlar', 'tovaringiz', 'katalog', 'katalogda', 'sotiladi', 'sotasiz', 'sotasizlar', 'sotaman', 'sotilyapti', 'savdo',
  'narx', 'narxi', 'narxlari', 'qancha', 'necha', 'boshqa', 'yana', 'hammasi', 'barchasi', 'royxat', 'ro',
  'что', 'какие', 'есть', 'продаете', 'продаёте', 'товары', 'товар', 'нужен', 'нужна', 'нужно', 'каталог',
  'what', 'which', 'do', 'you', 'sell', 'have', 'products', 'product', 'show', 'list', 'all', 'the', 'need', 'want', 'catalog', 'is', 'are', 'any',
]);

/** Query words that identify a product. Empty = the customer is browsing, not searching. */
export function productTerms(query: string): string[] {
  return keywords(query).filter((t) => !GENERIC.has(t));
}
/**
 * Uzbek attaches suffixes ("balonlar", "balonni", "moshinamga"), so a word also matches by
 * its stem (the word minus its last 2-3 letters, at least 4 letters left).
 */
export function stemOf(term: string): string | null {
  if (term.length < 6) return null;
  const stem = term.slice(0, term.length >= 8 ? -3 : -2);
  return stem.length >= 4 ? stem : null;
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
    const rows = await this.searchOnce(tenantId, args, limit);
    // The model often guesses a category the shop does not use ("balon" is not a category).
    // A wrong category must not hide products that match the words.
    if (rows.length === 0 && args.category) return this.searchOnce(tenantId, { ...args, category: undefined }, limit);
    return rows;
  }

  private async searchOnce(tenantId: string, args: ProductSearchArgs, limit: number): Promise<ProductRow[]> {
    const terms = productTerms(args.query);
    const filters = this.filters(args);

    const vector = await this.queryVector(args.query);

    const [keywordHits, vectorHits] = await this.dbs.withTenant(tenantId, async (tx) => {
      const match = (t: string) => {
        const like = `%${escapeLike(t)}%`;
        const stem = stemOf(t);
        const stemLike = stem ? `%${escapeLike(stem)}%` : like;
        const hit = (col: SQL | SQL.Aliased | AnyColumn) =>
          sql`(${col} ilike ${like} or ${col} ilike ${stemLike})`;
        return sql`(case when (${hit(products.name)} or ${hit(products.category)} or ${hit(products.description)} or ${hit(sql`coalesce(array_to_string(${products.tags}, ' '), '')`)}) then 1 else 0 end)`;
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
    if (a.category) out.push(sql`${products.category} ilike ${`%${escapeLike(a.category.trim())}%`}`);
    if (a.excludeAllergens?.length) {
      const arr = sql`array[${sql.join(a.excludeAllergens.map((v) => sql`${v.toLowerCase()}`), sql`, `)}]::text[]`;
      // Products that do not state allergens (null) stay in: "unknown" is not "contains".
      out.push(sql`not (lower(coalesce(${products.allergens}, '{}'::text[])::text)::text[] && ${arr})`);
    }
    return out;
  }

  private async queryVector(query: string): Promise<number[] | null> {
    if (!this.embedder || productTerms(query).length === 0) return null;
    try {
      return (await this.embedder.embed([query], 'query'))[0];
    } catch (e) {
      this.log.warn(`semantic search unavailable, using keywords only: ${(e as Error).message}`);
      return null;
    }
  }
}

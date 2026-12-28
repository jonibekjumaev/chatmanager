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
/**
 * Loosest word form: the first 4 letters ("diskalari" -> "disk" matches "diska"). Only used
 * as a second tier when the exact/stem match found nothing, so it cannot widen a good result.
 */
export function prefixOf(term: string): string | null {
  return term.length >= 5 ? term.slice(0, 4) : null;
}

const trigrams = (w: string) => {
  const p = `  ${w} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
};
/** Dice similarity of the letter trigrams of two words, 0..1 (like pg_trgm, but no extension needed). */
export function wordSimilarity(a: string, b: string): number {
  const x = trigrams(a.toLowerCase());
  const y = trigrams(b.toLowerCase());
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return (2 * common) / (x.size + y.size);
}
/** Best match of any query term against any word of a product's name/category/tags: tolerates typos and suffixes. */
export function fuzzyScore(terms: string[], p: { name: string; category: string | null; tags: string[] | null }): number {
  const words = [p.name, p.category ?? '', ...(p.tags ?? [])].flatMap((t) => t.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  let best = 0;
  for (const t of terms) for (const w of words) best = Math.max(best, wordSimilarity(t, w));
  return best;
}
const FUZZY_MIN = 0.45;
const FUZZY_POOL = 500;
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
    const terms = productTerms(args.query);
    const vector = await this.queryVector(args.query);
    // The model often guesses a category the shop does not use ("mashina diskalari").
    // The category is a hint: a wrong one must not hide products that match the words.
    const attempts: ProductSearchArgs[] = args.category ? [args, { ...args, category: undefined }] : [args];
    for (const a of attempts) {
      // Tier 1: the words (and their stems) + semantic hits. Tier 2: first 4 letters of each word.
      const exact = await this.searchOnce(tenantId, a, limit, terms, vector, 'exact');
      if (exact.length > 0 || terms.length === 0) return exact;
      const loose = await this.searchOnce(tenantId, a, limit, terms, null, 'prefix');
      if (loose.length > 0) return loose;
      // Tier 3: typos ("diskaa", "balun") by letter-trigram similarity, done in memory over the shop's catalog.
      const fuzzy = await this.fuzzy(tenantId, a, limit, terms);
      if (fuzzy.length > 0) return fuzzy;
    }
    return [];
  }

  private async fuzzy(tenantId: string, args: ProductSearchArgs, limit: number, terms: string[]): Promise<ProductRow[]> {
    const pool = await this.dbs.withTenant(tenantId, (tx) =>
      tx.select().from(products).where(and(...this.filters(args))).orderBy(products.name).limit(FUZZY_POOL),
    );
    return pool
      .map((p) => ({ p, s: fuzzyScore(terms, p) }))
      .filter((x) => x.s >= FUZZY_MIN)
      .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
      .slice(0, limit)
      .map((x) => x.p);
  }

  private async searchOnce(
    tenantId: string,
    args: ProductSearchArgs,
    limit: number,
    terms: string[],
    vector: number[] | null,
    mode: 'exact' | 'prefix',
  ): Promise<ProductRow[]> {
    const filters = this.filters(args);

    const [keywordHits, vectorHits] = await this.dbs.withTenant(tenantId, async (tx) => {
      const match = (t: string) => {
        const alt = mode === 'exact' ? stemOf(t) : prefixOf(t);
        const like = `%${escapeLike(mode === 'exact' ? t : (alt ?? t))}%`;
        const stemLike = alt ? `%${escapeLike(alt)}%` : like;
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

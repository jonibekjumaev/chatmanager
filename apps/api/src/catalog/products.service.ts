import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, ilike, sql } from 'drizzle-orm';
import { decodeCursor, encodeCursor } from '../common/cursor';
import { DbService } from '../db/db.service';
import { products } from '../db/schema';
import { contentHashOf, keyFor } from './normalize';
import { ImportService } from './import.service';

export interface ProductInput {
  name: string;
  sku?: string | null;
  category?: string | null;
  price?: string | null;
  description?: string | null;
  sizes?: string[] | null;
  ingredients?: string[] | null;
  allergens?: string[] | null;
  tags?: string[] | null;
  images?: string[] | null;
  isAvailable?: boolean;
}

type Row = typeof products.$inferSelect;
export const toProductDto = (p: Row) => ({
  id: p.id,
  sku: p.sku,
  name: p.name,
  category: p.category,
  price: p.price,
  description: p.description,
  sizes: p.sizes,
  ingredients: p.ingredients,
  allergens: p.allergens,
  tags: p.tags,
  images: p.images,
  isAvailable: p.isAvailable,
  /** True once the semantic-search vector matches the current text. */
  searchable: p.embeddingHash !== null && p.embeddingHash === p.contentHash,
  updatedAt: p.updatedAt.toISOString(),
});

type ListCursor = [string, string]; // [name, id]
const isListCursor = (v: unknown): v is ListCursor =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' && /^[0-9a-f-]{36}$/i.test(v[1]);

const pgCode = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;

@Injectable()
export class ProductsService {
  constructor(
    private readonly dbs: DbService,
    private readonly imports: ImportService,
  ) {}

  async list(tenantId: string, q: { limit: number; cursor?: string; search?: string; category?: string; available?: boolean }) {
    const after = q.cursor ? decodeCursor(q.cursor, isListCursor) : undefined;
    const rows = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(products)
        .where(
          and(
            q.search ? ilike(products.name, `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined,
            q.category ? ilike(products.category, q.category.replace(/[\\%_]/g, (c) => `\\${c}`)) : undefined,
            q.available !== undefined ? eq(products.isAvailable, q.available) : undefined,
            after ? sql`(${products.name}, ${products.id}) > (${after[0]}, ${after[1]})` : undefined,
          ),
        )
        .orderBy(asc(products.name), asc(products.id))
        .limit(q.limit + 1),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { items: page.map(toProductDto), nextCursor: rows.length > q.limit && last ? encodeCursor([last.name, last.id]) : null };
  }

  async get(tenantId: string, id: string) {
    const [p] = await this.dbs.withTenant(tenantId, (tx) => tx.select().from(products).where(eq(products.id, id)));
    if (!p) throw new NotFoundException('Product not found');
    return toProductDto(p);
  }

  async create(tenantId: string, input: ProductInput) {
    try {
      const [p] = await this.dbs.withTenant(tenantId, (tx) =>
        tx.insert(products).values({ ...this.columns(input), ...this.derived(input), tenantId, name: input.name }).returning(),
      );
      void this.imports.queueEmbedding(tenantId);
      return toProductDto(p);
    } catch (e) {
      this.rethrow(e);
    }
  }

  /** Partial update. Only the fields sent change; null clears an optional field. */
  async update(tenantId: string, id: string, patch: Partial<ProductInput>) {
    try {
      const p = await this.dbs.withTenant(tenantId, async (tx) => {
        const [cur] = await tx.select().from(products).where(eq(products.id, id)).for('update');
        if (!cur) throw new NotFoundException('Product not found');
        const merged = { ...cur, ...this.columns(patch) };
        const [updated] = await tx
          .update(products)
          .set({ ...this.columns(patch), ...this.derived(merged), updatedAt: new Date() })
          .where(eq(products.id, id))
          .returning();
        return updated;
      });
      // Only a change of the searchable text needs a new vector (a price or availability change does not).
      if (patch.name !== undefined || patch.category !== undefined || patch.description !== undefined || patch.ingredients !== undefined || patch.tags !== undefined) {
        void this.imports.queueEmbedding(tenantId);
      }
      return toProductDto(p);
    } catch (e) {
      this.rethrow(e);
    }
  }

  async remove(tenantId: string, id: string) {
    try {
      const gone = await this.dbs.withTenant(tenantId, (tx) => tx.delete(products).where(eq(products.id, id)).returning({ id: products.id }));
      if (!gone.length) throw new NotFoundException('Product not found');
    } catch (e) {
      if (pgCode(e) === '23503') {
        throw new ConflictException('This product is used by a lead. Mark it unavailable instead of deleting it.');
      }
      throw e;
    }
  }

  private columns(i: Partial<ProductInput>) {
    const out: Partial<typeof products.$inferInsert> = {};
    if (i.name !== undefined) out.name = i.name;
    if (i.sku !== undefined) out.sku = i.sku;
    if (i.category !== undefined) out.category = i.category;
    if (i.price !== undefined) out.price = i.price;
    if (i.description !== undefined) out.description = i.description;
    if (i.sizes !== undefined) out.sizes = i.sizes;
    if (i.ingredients !== undefined) out.ingredients = i.ingredients;
    if (i.allergens !== undefined) out.allergens = i.allergens;
    if (i.tags !== undefined) out.tags = i.tags;
    if (i.images !== undefined) out.images = i.images;
    if (i.isAvailable !== undefined) out.isAvailable = i.isAvailable;
    return out;
  }

  /** importKey and contentHash always follow the product's current name/code/text. */
  private derived(p: { name?: string; sku?: string | null; category?: string | null; description?: string | null; ingredients?: string[] | null; tags?: string[] | null }) {
    const name = p.name as string;
    return {
      importKey: keyFor(p.sku ?? null, name),
      contentHash: contentHashOf({ name, category: p.category ?? null, description: p.description ?? null, ingredients: p.ingredients ?? null, tags: p.tags ?? null }),
    };
  }

  private rethrow(e: unknown): never {
    if (pgCode(e) === '23505') throw new ConflictException('A product with this name or code already exists');
    throw e;
  }
}

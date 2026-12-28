import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, eq, inArray, lt, notInArray, sql } from 'drizzle-orm';
import { loadEnv } from '../config/env';
import { Db, DbService } from '../db/db.service';
import { importBatches, products } from '../db/schema';
import { EmbedJob } from '../queue/queue.constants';
import { EMBED_QUEUE_TOKEN } from '../queue/queue.module';
import {
  autoMap, Mapping, NormalizedProduct, normalizeRow, PRODUCT_FIELDS, REQUIRED_FIELDS, RowIssue, validateMapping,
} from './normalize';
import { parseTable } from './parse';

/** Rows exactly as read from the file, with the row number the owner sees. */
interface StoredRow {
  n: number;
  c: string[];
}
type Batch = typeof importBatches.$inferSelect;

const MAX_DRAFTS_PER_SHOP = 10;
const SHOWN_ERRORS = 100;
const SHOWN_WARNINGS = 50;
const SAMPLE = 10;
const CHUNK = 500;

export interface Evaluation {
  valid: { n: number; product: NormalizedProduct }[];
  issues: RowIssue[];
  invalidRows: number;
  warningRows: number;
}

/** Pure: the same raw rows and mapping always give the same result. */
export function evaluate(rows: StoredRow[], mapping: Mapping): Evaluation {
  const valid: Evaluation['valid'] = [];
  const issues: RowIssue[] = [];
  const firstRowOfKey = new Map<string, number>();
  const invalid = new Set<number>();
  const warned = new Set<number>();

  for (const r of rows) {
    const res = normalizeRow(r.c, mapping, r.n);
    issues.push(...res.issues);
    if (res.issues.some((i) => i.severity === 'warning')) warned.add(r.n);
    if (!res.ok) {
      invalid.add(r.n);
      continue;
    }
    const first = firstRowOfKey.get(res.product.importKey);
    if (first !== undefined) {
      invalid.add(r.n);
      issues.push({ row: r.n, field: res.product.sku ? 'sku' : 'name', severity: 'error', message: `Same product as row ${first} (same ${res.product.sku ? 'code' : 'name'})` });
      continue;
    }
    firstRowOfKey.set(res.product.importKey, r.n);
    valid.push({ n: r.n, product: res.product });
  }
  return { valid, issues, invalidRows: invalid.size, warningRows: warned.size };
}

export interface ImportPreview {
  id: string;
  filename: string;
  status: string;
  headers: string[];
  mapping: Mapping;
  missingRequired: string[];
  totalRows: number;
  validRows: number;
  invalidRows: number;
  warningRows: number;
  willCreate: number;
  willUpdate: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  sample: Record<string, unknown>[];
  result: unknown;
}

export interface CommitOptions {
  /** Import the valid rows even though some rows have errors. Default: refuse. */
  skipInvalid: boolean;
  /** What to do with products that are in the shop but not in the file. */
  missing: 'keep' | 'unavailable';
}

@Injectable()
export class ImportService {
  private readonly log = new Logger(ImportService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(EMBED_QUEUE_TOKEN) private readonly embedQueue: Queue<EmbedJob>,
  ) {}

  /** Step 1: read the file, guess the columns, store everything, return a preview. Nothing in the catalog changes. */
  async create(tenantId: string, userId: string, filename: string, buffer: Buffer): Promise<ImportPreview> {
    const table = await parseTable(buffer);
    const mapping = autoMap(table.headers);
    const rows: StoredRow[] = table.rows.map((c, i) => ({ n: table.rowNumbers[i], c }));

    const batch = await this.dbs.withTenant(tenantId, async (tx) => {
      // Old files are not needed any more; keep each shop's pile small.
      await tx.delete(importBatches).where(and(eq(importBatches.status, 'draft'), lt(importBatches.createdAt, sql`now() - interval '24 hours'`)));
      await tx.delete(importBatches).where(and(eq(importBatches.status, 'committed'), lt(importBatches.createdAt, sql`now() - interval '7 days'`)));
      const [b] = await tx
        .insert(importBatches)
        .values({ tenantId, userId, filename, headers: table.headers, rows, mapping })
        .returning();
      await tx.execute(sql`
        delete from import_batches where status = 'draft' and id not in (
          select id from import_batches where status = 'draft' order by created_at desc limit ${MAX_DRAFTS_PER_SHOP})`);
      return b;
    });
    return this.preview(tenantId, batch);
  }

  async get(tenantId: string, id: string): Promise<ImportPreview> {
    const batch = await this.dbs.withTenant(tenantId, (tx) => this.load(tx, id));
    return this.preview(tenantId, batch);
  }

  /** Step 2 (optional): the owner corrects which column is which. Re-checks everything without re-uploading. */
  async setMapping(tenantId: string, id: string, input: unknown): Promise<ImportPreview> {
    const batch = await this.dbs.withTenant(tenantId, async (tx) => {
      const b = await this.load(tx, id);
      if (b.status !== 'draft') throw new ConflictException('This import was already applied');
      const mapping = validateMapping(input, (b.headers as string[]).length);
      if (!mapping) throw new BadRequestException('Invalid mapping: use column numbers from the file, each column once');
      const [updated] = await tx.update(importBatches).set({ mapping }).where(eq(importBatches.id, id)).returning();
      return updated;
    });
    return this.preview(tenantId, batch);
  }

  /** Step 3: apply. Create new products, update changed ones, leave identical ones alone. One transaction. */
  async commit(tenantId: string, id: string, opts: CommitOptions) {
    const result = await this.dbs.withTenant(tenantId, async (tx) => {
      // Lock the batch so a double click cannot apply it twice.
      const [b] = await tx.select().from(importBatches).where(eq(importBatches.id, id)).for('update');
      if (!b) throw new NotFoundException('Import not found');
      if (b.status !== 'draft') throw new ConflictException('This import was already applied');

      const mapping = b.mapping as Mapping;
      const missingRequired = REQUIRED_FIELDS.filter((f) => mapping[f] === null);
      if (missingRequired.length) throw new BadRequestException(`Choose the column for: ${missingRequired.join(', ')}`);

      const ev = evaluate(b.rows as StoredRow[], mapping);
      if (ev.invalidRows > 0 && !opts.skipInvalid) {
        throw new BadRequestException(`${ev.invalidRows} rows have errors. Fix the file, or confirm with skipInvalid to import only the valid rows.`);
      }
      if (ev.valid.length === 0) throw new BadRequestException('There are no valid products to import');

      let created = 0;
      let updated = 0;
      for (let i = 0; i < ev.valid.length; i += CHUNK) {
        const chunk = ev.valid.slice(i, i + CHUNK).map((v) => v.product);
        const rows = await tx
          .insert(products)
          .values(chunk.map((p) => ({ tenantId, ...p, sizes: p.sizes })))
          .onConflictDoUpdate({
            target: [products.tenantId, products.importKey],
            set: {
              sku: sql`excluded.sku`, name: sql`excluded.name`, category: sql`excluded.category`, price: sql`excluded.price`,
              description: sql`excluded.description`, sizes: sql`excluded.sizes`, ingredients: sql`excluded.ingredients`,
              allergens: sql`excluded.allergens`, tags: sql`excluded.tags`, images: sql`excluded.images`,
              isAvailable: sql`excluded.is_available`, contentHash: sql`excluded.content_hash`, updatedAt: sql`now()`,
            },
            // Identical rows are skipped entirely: no write, no re-embedding, not counted as updated.
            setWhere: sql`(${products.sku}, ${products.name}, ${products.category}, ${products.price}, ${products.description}, ${products.sizes}, ${products.ingredients}, ${products.allergens}, ${products.tags}, ${products.images}, ${products.isAvailable}) is distinct from (excluded.sku, excluded.name, excluded.category, excluded.price, excluded.description, excluded.sizes, excluded.ingredients, excluded.allergens, excluded.tags, excluded.images, excluded.is_available)`,
          })
          .returning({ inserted: sql<boolean>`(xmax = 0)` });
        for (const r of rows) r.inserted ? created++ : updated++;
      }

      let markedUnavailable = 0;
      if (opts.missing === 'unavailable') {
        const keys = ev.valid.map((v) => v.product.importKey);
        const gone = await tx
          .update(products)
          .set({ isAvailable: false, updatedAt: sql`now()` })
          .where(and(eq(products.isAvailable, true), notInArray(products.importKey, keys)))
          .returning({ id: products.id });
        markedUnavailable = gone.length;
      }

      const summary = {
        created, updated, unchanged: ev.valid.length - created - updated, skippedInvalid: ev.invalidRows, markedUnavailable,
      };
      // The raw rows are no longer needed once applied.
      await tx.update(importBatches).set({ status: 'committed', committedAt: new Date(), result: summary, rows: [] }).where(eq(importBatches.id, id));
      return summary;
    });

    const embeddingQueued = result.created + result.updated > 0 ? await this.queueEmbedding(tenantId) : false;
    return { ...result, embeddingQueued };
  }

  /** Ask the worker to embed new and changed products. A failure here must not undo the import. */
  async queueEmbedding(tenantId: string): Promise<boolean> {
    if (!loadEnv().EMBEDDINGS_ENABLED) return false;
    try {
      await this.embedQueue.add('embed', { tenantId });
      return true;
    } catch (e) {
      this.log.error(`could not queue embedding: ${(e as Error).message}`);
      return false;
    }
  }

  private async load(tx: Db, id: string): Promise<Batch> {
    const [b] = await tx.select().from(importBatches).where(eq(importBatches.id, id));
    if (!b) throw new NotFoundException('Import not found');
    return b;
  }

  private async preview(tenantId: string, b: Batch): Promise<ImportPreview> {
    const mapping = b.mapping as Mapping;
    const rows = b.rows as StoredRow[];
    const ev = evaluate(rows, mapping);
    const missingRequired = REQUIRED_FIELDS.filter((f) => mapping[f] === null);

    // How many of the valid rows already exist in the shop?
    let willUpdate = 0;
    if (b.status === 'draft' && !missingRequired.length) {
      const keys = ev.valid.map((v) => v.product.importKey);
      for (let i = 0; i < keys.length; i += 2000) {
        const found = await this.dbs.withTenant(tenantId, (tx) =>
          tx.select({ k: products.importKey }).from(products).where(inArray(products.importKey, keys.slice(i, i + 2000))),
        );
        willUpdate += found.length;
      }
    }
    const errors = ev.issues.filter((i) => i.severity === 'error');
    const warnings = ev.issues.filter((i) => i.severity === 'warning');
    return {
      id: b.id,
      filename: b.filename,
      status: b.status,
      headers: b.headers as string[],
      mapping,
      missingRequired,
      totalRows: rows.length,
      validRows: ev.valid.length,
      invalidRows: ev.invalidRows,
      warningRows: ev.warningRows,
      willCreate: ev.valid.length - willUpdate,
      willUpdate,
      errors: errors.slice(0, SHOWN_ERRORS),
      warnings: warnings.slice(0, SHOWN_WARNINGS),
      sample: ev.valid.slice(0, SAMPLE).map(({ n, product: p }) => ({
        row: n, name: p.name, sku: p.sku, category: p.category, price: p.price, sizes: p.sizes,
        ingredients: p.ingredients, allergens: p.allergens, tags: p.tags, isAvailable: p.isAvailable,
      })),
      result: b.result,
    };
  }
}

export const IMPORT_FIELDS = PRODUCT_FIELDS;

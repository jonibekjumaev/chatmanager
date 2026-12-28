import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { products } from '../../db/schema';
import { embeddingText } from '../normalize';
import { EMBEDDING_CLIENT, EmbeddingClient } from './embedding.client';

const BATCH = 64;
const MAX_ROUNDS = 200; // 200 x 64 = 12,800 products; a safety stop, the job can simply run again

@Injectable()
export class EmbeddingService {
  private readonly log = new Logger(EmbeddingService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(EMBEDDING_CLIENT) private readonly client: EmbeddingClient | null,
  ) {}

  /**
   * Worker start-up backfill: shops whose products lack a vector from the current model
   * (embeddings just switched on, or provider/model changed). Returns shop ids to enqueue.
   */
  async tenantsNeedingEmbeddings(): Promise<string[]> {
    if (!this.client) return [];
    const res = await this.dbs.db.execute<{ tenant_id: string }>(sql`select * from list_tenants_needing_embeddings(${this.client.model})`);
    return res.rows.map((r) => r.tenant_id);
  }

  /**
   * Embed every product of a shop whose text changed (or was never embedded, or was
   * embedded by another model). Idempotent and safe to run twice at once: a vector is only
   * written if the product still has the text it was computed from.
   */
  async embedStale(tenantId: string): Promise<{ embedded: number }> {
    if (!this.client) return { embedded: 0 };
    const model = this.client.model;
    let embedded = 0;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const batch = await this.dbs.withTenant(tenantId, (tx) =>
        tx
          .select()
          .from(products)
          .where(
            or(
              isNull(products.embeddingHash),
              sql`${products.embeddingHash} <> ${products.contentHash}`,
              sql`${products.embeddingModel} is distinct from ${model}`,
            ),
          )
          .orderBy(products.id)
          .limit(BATCH),
      );
      if (batch.length === 0) break;

      const vectors = await this.client.embed(batch.map((p) => embeddingText(p)), 'document');

      let written = 0;
      await this.dbs.withTenant(tenantId, async (tx) => {
        for (const [i, p] of batch.entries()) {
          const done = await tx
            .update(products)
            .set({ embedding: vectors[i], embeddingHash: p.contentHash, embeddingModel: model, embeddedAt: new Date() })
            // Edited while we were embedding? Then the hash differs and the next round redoes it.
            .where(and(eq(products.id, p.id), eq(products.contentHash, p.contentHash)))
            .returning({ id: products.id });
          written += done.length;
        }
      });
      embedded += written;
      if (written === 0) break; // everything changed under us; let a later job pick it up
    }
    if (embedded) this.log.log(`embedded ${embedded} products for tenant ${tenantId}`);
    return { embedded };
  }
}

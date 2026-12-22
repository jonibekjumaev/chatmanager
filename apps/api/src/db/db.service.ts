import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import { loadEnv } from '../config/env';

export type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly pool = new Pool({ connectionString: loadEnv().DATABASE_URL });
  readonly db: Db = drizzle(this.pool, { schema });

  /**
   * Run `fn` inside a transaction scoped to one tenant.
   * `set_config(..., true)` is the parameterised form of SET LOCAL: the value
   * lives only until the transaction ends, so a pooled connection can never
   * leak one shop's tenant id into another request. RLS policies read it via
   * current_setting('app.tenant_id').
   */
  withTenant<T>(tenantId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return fn(tx as unknown as Db);
    });
  }

  async ping(): Promise<boolean> {
    await this.db.execute(sql`select 1`);
    return true;
  }

  private closing?: Promise<void>;
  /** Idempotent: the worker's own stop handler and Nest's shutdown hooks may both call it. */
  onModuleDestroy() {
    return (this.closing ??= this.pool.end());
  }
}

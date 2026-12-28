import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { loadEnv } from '../../config/env';
import { decryptSecret } from '../../crypto/secrets';
import { DbService } from '../../db/db.service';
import { channelConnections } from '../../db/schema';

/** Reads and decrypts the access token of a shop's Instagram account. Inside the shop's RLS scope. */
@Injectable()
export class InstagramTokenStore {
  constructor(private readonly dbs: DbService) {}

  async get(tenantId: string, accountId: string): Promise<string | null> {
    const [row] = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .select({ t: channelConnections.tokenEncrypted, status: channelConnections.status })
        .from(channelConnections)
        .where(and(eq(channelConnections.channel, 'instagram'), eq(channelConnections.connectionId, accountId))),
    );
    if (!row?.t || row.status !== 'active') return null;
    return decryptSecret(row.t, loadEnv().SECRETS_KEY);
  }
}

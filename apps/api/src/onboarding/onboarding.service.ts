import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { loadEnv } from '../config/env';
import { DbService } from '../db/db.service';
import { agentConfigs, channelConnections, products, tenants } from '../db/schema';

export type StepKey = 'owner_telegram' | 'business' | 'catalog' | 'agent';

/**
 * The setup checklist. Nothing is stored per step: each one is "done" when the data it is
 * about exists, so changing things later in the settings keeps it correct.
 */
@Injectable()
export class OnboardingService {
  constructor(private readonly dbs: DbService) {}

  async get(tenantId: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const [t] = await tx
        .select({ chat: tenants.ownerTelegramChatId, dismissed: tenants.onboardingDismissedAt })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const [biz] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(channelConnections)
        .where(sql`${channelConnections.channel} = 'telegram' and ${channelConnections.status} = 'active'`);
      const [prod] = await tx.select({ n: sql<number>`count(*)::int` }).from(products);
      const [cfg] = await tx.select({ version: agentConfigs.version }).from(agentConfigs);
      const steps: { key: StepKey; done: boolean }[] = [
        { key: 'owner_telegram', done: t?.chat != null },
        { key: 'business', done: biz.n > 0 },
        { key: 'catalog', done: prod.n > 0 },
        // The shop starts on version 1; any save of the AI settings makes it 2.
        { key: 'agent', done: (cfg?.version ?? 1) > 1 },
      ];
      return {
        dismissed: t?.dismissed != null,
        complete: steps.every((s) => s.done),
        // Shown in the Business instructions ("find @bot in Chatbots").
        botUsername: loadEnv().TELEGRAM_BOT_USERNAME ?? null,
        steps,
      };
    });
  }

  async dismiss(tenantId: string, dismissed: boolean) {
    await this.dbs.withTenant(tenantId, (tx) =>
      tx.update(tenants).set({ onboardingDismissedAt: dismissed ? new Date() : null }).where(eq(tenants.id, tenantId)),
    );
    return this.get(tenantId);
  }
}

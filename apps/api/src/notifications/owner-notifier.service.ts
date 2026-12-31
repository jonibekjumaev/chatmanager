import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { TelegramApiError } from '../channels/telegram-api';
import { loadEnv } from '../config/env';
import { Db, DbService } from '../db/db.service';
import { contacts, conversations, leads, messages, ownerNotifications, products, tenants } from '../db/schema';
import { EventsService } from '../events/events.service';
import { NotifyJob } from '../queue/queue.constants';
import { NOTIFY_QUEUE_TOKEN } from '../queue/queue.module';
import { handoffMessage, leadMessage, subscriptionExpiredMessage, testMessage } from './messages';
import { NotifyStrategy, OwnerTarget, StrategyUnavailableError } from './strategies';

export const NOTIFY_STRATEGIES = Symbol('NOTIFY_STRATEGIES');
export type NotifyStrategies = Record<'telegram' | 'call', NotifyStrategy>;

export type NotifyResult = 'sent' | 'skipped' | 'failed';

/** Subject of the notification is gone (lead deleted...). Nothing to say, nothing to retry. */
class SubjectMissing extends Error {}

/**
 * The one place that tells the shop owner something (architecture doc: "one OwnerNotifier,
 * separate strategies"). Delivery strategies are picked by `tenants.notify_channel`.
 *
 * Guarantees:
 *  - at-least-once: the row is written with the lead/handoff (see outbox.ts), retried by the
 *    queue, and re-queued by `sweep()` if even the queue was down;
 *  - no duplicates in normal operation: the row is locked while sending and marked `sent` in
 *    the same transaction. If the process dies after Telegram accepted but before the commit,
 *    the owner may get one message twice. That beats losing a lead.
 */
@Injectable()
export class OwnerNotifier {
  private readonly log = new Logger(OwnerNotifier.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(NOTIFY_STRATEGIES) private readonly strategies: NotifyStrategies,
    @Inject(NOTIFY_QUEUE_TOKEN) private readonly queue: Queue<NotifyJob>,
  ) {}

  async deliver(job: NotifyJob): Promise<NotifyResult> {
    try {
      return await this.dbs.withTenant(job.tenantId, async (tx) => {
        // SKIP LOCKED: a second worker handling the same row just steps aside.
        const [n] = await tx
          .select()
          .from(ownerNotifications)
          .where(eq(ownerNotifications.id, job.notificationId))
          .for('update', { skipLocked: true });
        if (!n || n.status !== 'pending') {
          this.log.log(`notification ${job.notificationId} skipped (${n ? `status ${n.status}` : 'missing or locked'})`);
          return 'skipped' as const;
        }

        const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, job.tenantId));
        if (!tenant) throw new SubjectMissing('tenant not found');

        const text = await this.compose(tx, n.kind, n.refId, tenant.name);
        const target: OwnerTarget = {
          tenantId: tenant.id,
          telegramChatId: tenant.ownerTelegramChatId,
          phone: tenant.ownerPhone,
        };
        const channel = await this.sendWithFallback(tenant.notifyChannel, target, text);

        await tx
          .update(ownerNotifications)
          .set({
            status: 'sent',
            channel,
            attempts: sql`${ownerNotifications.attempts} + 1`,
            lastError: null,
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(ownerNotifications.id, n.id));
        this.log.log(`owner notified: ${n.kind} ${n.refId} via ${channel} (tenant ${job.tenantId})`);
        return 'sent' as const;
      });
    } catch (e) {
      return this.handleError(job, e);
    }
  }

  /** The queue gave up (all attempts used): make that visible instead of silently losing it. */
  async markFailed(job: NotifyJob, error: Error): Promise<void> {
    await this.fail(job, error.message, true);
  }

  /**
   * Re-queue rows that have been `pending` for a while: Redis was down when the lead was
   * saved, or the worker died. Cheap and idempotent, run it every minute.
   */
  async sweep(olderThanSeconds = 120, limit = 100): Promise<number> {
    const res = await this.dbs.db.execute(
      sql`select id, tenant_id from list_stale_notifications(make_interval(secs => ${olderThanSeconds}), ${limit})`,
    );
    const rows = res.rows as { id: string; tenant_id: string }[];
    for (const r of rows) {
      // Not the deterministic id: a finished job with that id would make `add` a no-op.
      await this.queue.add(
        'notify',
        { tenantId: r.tenant_id, notificationId: r.id },
        { jobId: `notify-${r.id}-sweep-${Date.now()}` },
      );
    }
    return rows.length;
  }

  // ---- internals ---------------------------------------------------------------------

  /** Preferred strategy first. If it is unavailable (stub, no phone...) fall back to Telegram. */
  private async sendWithFallback(preferred: string, target: OwnerTarget, text: string) {
    const primary = this.strategies[preferred === 'call' ? 'call' : 'telegram'];
    try {
      await primary.send(target, text);
      return primary.channel;
    } catch (e) {
      if (!(e instanceof StrategyUnavailableError) || primary.channel === 'telegram') throw e;
      this.log.warn(`${primary.channel} unavailable for tenant ${target.tenantId} (${e.message}); using telegram`);
      await this.strategies.telegram.send(target, text);
      return 'telegram' as const;
    }
  }

  private async compose(tx: Db, kind: string, refId: string, shop: string): Promise<string> {
    const origin = loadEnv().DASHBOARD_ORIGIN;
    // Telegram will not make a localhost link clickable; only include real https links.
    const chatUrl = (conversationId: string | null) =>
      conversationId && origin.startsWith('https://') ? `${origin.replace(/\/$/, '')}/inbox/${conversationId}` : null;

    if (kind === 'test') return testMessage(shop);
    if (kind === 'subscription') {
      // refId = "expired:<plan>:<period end ISO>"
      return subscriptionExpiredMessage(shop, refId.split(':')[1] === 'trial');
    }

    if (kind === 'lead') {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, refId));
      if (!lead) throw new SubjectMissing(`lead ${refId} not found`);
      let product: string | null = null;
      if (lead.productId) {
        const [p] = await tx.select({ name: products.name }).from(products).where(eq(products.id, lead.productId));
        product = p?.name ?? null;
      }
      let channel = 'telegram';
      if (lead.conversationId) {
        const [c] = await tx.select({ channel: conversations.channel }).from(conversations).where(eq(conversations.id, lead.conversationId));
        if (c) channel = c.channel;
      }
      return leadMessage({
        name: lead.name,
        phone: lead.phone,
        product,
        note: lead.note,
        channel,
        chatUrl: chatUrl(lead.conversationId),
      });
    }

    if (kind === 'handoff') {
      // refId = "<conversationId>:<handoffAt ISO>"
      const conversationId = refId.split(':')[0];
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
      if (!conv) throw new SubjectMissing(`conversation ${conversationId} not found`);
      const [contact] = await tx.select().from(contacts).where(eq(contacts.id, conv.contactId));
      const [last] = await tx
        .select({ text: messages.text })
        .from(messages)
        .where(eq(messages.conversationId, conv.id))
        .orderBy(sql`${messages.seq} desc`)
        .limit(1);
      return handoffMessage({
        customer: contact?.name ?? contact?.phone ?? 'Noma\u02bclum mijoz',
        reason: conv.handoffReason ?? 'Sabab ko\u02bfrsatilmagan',
        lastMessage: last?.text ?? null,
        channel: conv.channel,
        chatUrl: chatUrl(conv.id),
      });
    }
    throw new SubjectMissing(`unknown notification kind ${kind}`);
  }

  private async handleError(job: NotifyJob, e: unknown): Promise<NotifyResult> {
    const err = e instanceof Error ? e : new Error(String(e));
    const permanent =
      err instanceof SubjectMissing ||
      err instanceof StrategyUnavailableError ||
      (err instanceof TelegramApiError && err.permanent);
    if (permanent) {
      // Retrying a "chat not found" for an hour helps nobody. Record it where the owner/admin can see it.
      await this.fail(job, err.message, true);
      this.log.warn(`notification ${job.notificationId} failed permanently: ${err.message}`);
      return 'failed';
    }
    await this.fail(job, err.message, false);
    // Transient (network, 429, 5xx): let the queue's backoff retry.
    throw err;
  }

  /** Record an attempt. `final` closes the row as failed and tells the dashboard. */
  private async fail(job: NotifyJob, message: string, final: boolean): Promise<void> {
    const reason = message.slice(0, 500);
    const row = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [n] = await tx
        .update(ownerNotifications)
        .set({
          attempts: sql`${ownerNotifications.attempts} + 1`,
          lastError: reason,
          updatedAt: new Date(),
          ...(final ? { status: 'failed' } : {}),
        })
        // Never overwrite a notification that was delivered in the meantime.
        .where(sql`${ownerNotifications.id} = ${job.notificationId} and ${ownerNotifications.status} = 'pending'`)
        .returning();
      return n;
    });
    if (final && row) {
      await this.events.publish(job.tenantId, {
        name: 'notify:failed',
        data: { kind: row.kind, refId: row.refId, reason },
      });
    }
  }
}

import { ConflictException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, desc, eq, sql } from 'drizzle-orm';
import { callTelegram, TelegramApiError } from '../channels/telegram-api';
import { loadEnv } from '../config/env';
import { Db, DbService } from '../db/db.service';
import { campaignDeliveries, campaigns, contacts, tenants } from '../db/schema';
import { CampaignJob } from '../queue/queue.constants';
import { CAMPAIGN_QUEUE_TOKEN } from '../queue/queue.module';
import { customerStats, NO_ORDERS, segmentCase, SEGMENTS } from './rfm';

export const CAMPAIGN_LIMITS = { name: 100, text: 1000, maxRecipients: 1000, startsPerDay: 3 } as const;
/** 'all' = every customer who agreed to messages; the others are RFM segments. */
export const AUDIENCES = ['all', ...SEGMENTS, NO_ORDERS] as const;
export type Audience = (typeof AUDIENCES)[number];

export const OPT_OUT_HINT = 'Obunani bekor qilish: /stop';

type Campaign = typeof campaigns.$inferSelect;

@Injectable()
export class CampaignsService {
  private readonly log = new Logger(CampaignsService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(CAMPAIGN_QUEUE_TOKEN) private readonly queue: Queue<CampaignJob>,
  ) {}

  /** Customers a campaign to this audience would reach: agreed to messages and linked to the bot. */
  private recipients(tx: Db, audience: Audience) {
    return tx.execute<{ id: string }>(sql`
      select id from (select s.*, ${segmentCase()} as segment from (${customerStats}) s) t
      where marketing_opt_in and has_bot and channel = 'telegram'
        ${audience === 'all' ? sql`` : audience === NO_ORDERS ? sql`and segment is null` : sql`and segment = ${audience}`}`);
  }

  async preview(tenantId: string, audience: Audience) {
    const r = await this.dbs.withTenant(tenantId, (tx) => this.recipients(tx, audience));
    return { audience, recipients: r.rows.length };
  }

  private async counts(tx: Db, ids: string[]) {
    if (ids.length === 0) return new Map<string, Record<string, number>>();
    const r = await tx.execute<{ campaign_id: string; status: string; n: number }>(sql`
      select campaign_id, status, count(*)::int as n from campaign_deliveries
      where campaign_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) group by campaign_id, status`);
    const out = new Map<string, Record<string, number>>();
    for (const row of r.rows) out.set(row.campaign_id, { ...(out.get(row.campaign_id) ?? {}), [row.status]: row.n });
    return out;
  }
  private view(c: Campaign, counts: Record<string, number> = {}) {
    const n = (k: string) => counts[k] ?? 0;
    return {
      id: c.id,
      name: c.name,
      text: c.text,
      audience: c.segment,
      status: c.status,
      createdAt: c.createdAt.toISOString(),
      startedAt: c.startedAt?.toISOString() ?? null,
      finishedAt: c.finishedAt?.toISOString() ?? null,
      stats: { total: n('pending') + n('sent') + n('failed') + n('skipped'), pending: n('pending'), sent: n('sent'), failed: n('failed'), skipped: n('skipped') },
    };
  }

  async list(tenantId: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const rows = await tx.select().from(campaigns).orderBy(desc(campaigns.createdAt)).limit(50);
      const counts = await this.counts(tx, rows.map((r) => r.id));
      return { items: rows.map((r) => this.view(r, counts.get(r.id))) };
    });
  }

  async get(tenantId: string, id: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id));
      if (!c) throw new NotFoundException('Campaign not found');
      return this.view(c, (await this.counts(tx, [id])).get(id));
    });
  }

  async create(tenantId: string, userId: string, input: { name: string; text: string; audience: Audience }) {
    const [c] = await this.dbs.withTenant(tenantId, (tx) =>
      tx.insert(campaigns).values({ tenantId, name: input.name, text: input.text, segment: input.audience, createdBy: userId }).returning(),
    );
    return this.view(c);
  }

  async remove(tenantId: string, id: string) {
    await this.dbs.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for('update');
      if (!c) throw new NotFoundException('Campaign not found');
      if (c.status !== 'draft') throw new ConflictException('Only a draft can be deleted');
      await tx.delete(campaigns).where(eq(campaigns.id, id));
    });
  }

  /**
   * Start sending. The audience is fixed now (one delivery row per customer). Calling it again on a
   * campaign that is already sending just re-queues what is still pending (Redis was down, worker restarted).
   */
  async start(tenantId: string, id: string) {
    const pending = await this.dbs.withTenant(tenantId, async (tx) => {
      // One start at a time per shop: the limits below must not be raced.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'campaign:' + tenantId}))`);
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for('update');
      if (!c) throw new NotFoundException('Campaign not found');
      if (c.status === 'sending') return this.pendingIds(tx, id);
      if (c.status !== 'draft') throw new ConflictException(`Campaign is ${c.status}`);

      const [active] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.status, 'sending'));
      if (active) throw new ConflictException('Another campaign is still sending');
      const today = await tx.execute<{ n: number }>(sql`select count(*)::int as n from campaigns where started_at >= date_trunc('day', now())`);
      if ((today.rows[0]?.n ?? 0) >= CAMPAIGN_LIMITS.startsPerDay) {
        throw new ConflictException(`At most ${CAMPAIGN_LIMITS.startsPerDay} campaigns per day`);
      }
      const r = await this.recipients(tx, c.segment as Audience);
      if (r.rows.length === 0) throw new UnprocessableEntityException('No customer in this audience has agreed to messages yet');
      if (r.rows.length > CAMPAIGN_LIMITS.maxRecipients) {
        throw new UnprocessableEntityException(`At most ${CAMPAIGN_LIMITS.maxRecipients} recipients per campaign`);
      }
      await tx.insert(campaignDeliveries).values(r.rows.map((x) => ({ tenantId, campaignId: id, contactId: x.id })));
      await tx.update(campaigns).set({ status: 'sending', startedAt: new Date() }).where(eq(campaigns.id, id));
      return this.pendingIds(tx, id);
    });

    // After the commit. A failure here leaves the rows pending; start() again re-queues them.
    await this.enqueue(tenantId, pending);
    return this.get(tenantId, id);
  }

  private async pendingIds(tx: Db, campaignId: string) {
    const rows = await tx
      .select({ id: campaignDeliveries.id })
      .from(campaignDeliveries)
      .where(and(eq(campaignDeliveries.campaignId, campaignId), eq(campaignDeliveries.status, 'pending')));
    return rows.map((r) => r.id);
  }

  private async enqueue(tenantId: string, ids: string[]) {
    // jobId = delivery id: re-queueing never duplicates a job that is still waiting.
    await this.queue.addBulk(ids.map((deliveryId) => ({ name: 'send', data: { tenantId, deliveryId }, opts: { jobId: `cd-${deliveryId}` } })));
  }

  /** Stop: whatever has not been sent yet is skipped. Messages already sent cannot be recalled. */
  async cancel(tenantId: string, id: string) {
    await this.dbs.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for('update');
      if (!c) throw new NotFoundException('Campaign not found');
      if (c.status !== 'sending' && c.status !== 'draft') throw new ConflictException(`Campaign is ${c.status}`);
      await tx
        .update(campaignDeliveries)
        .set({ status: 'skipped', error: 'cancelled' })
        .where(and(eq(campaignDeliveries.campaignId, id), eq(campaignDeliveries.status, 'pending')));
      await tx.update(campaigns).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(campaigns.id, id));
    });
    return this.get(tenantId, id);
  }

  // ---------- worker side ----------

  /** Replaceable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  /** Send one message. Retryable failures throw (the queue retries with backoff). */
  async deliver(job: CampaignJob): Promise<'sent' | 'skipped' | 'failed'> {
    const row = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [d] = await tx.select().from(campaignDeliveries).where(eq(campaignDeliveries.id, job.deliveryId));
      if (!d) return null;
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, d.campaignId));
      const [contact] = await tx.select().from(contacts).where(eq(contacts.id, d.contactId));
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, job.tenantId));
      return c && contact ? { d, c, contact, shop: t?.name ?? '' } : null;
    });
    if (!row) throw new Error(`delivery ${job.deliveryId} not found`);
    if (row.d.status !== 'pending') return 'skipped'; // a retry of something already settled

    const skip = async (why: string) => {
      await this.settle(job, 'skipped', why);
      return 'skipped' as const;
    };
    if (row.c.status !== 'sending') return skip('campaign not running');
    // Consent is checked again at send time: "/stop" may have come in while the job was waiting.
    if (!row.contact.marketingOptIn || !row.contact.botChatId) return skip('customer opted out');

    const token = loadEnv().TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
    try {
      await callTelegram(
        token,
        'sendMessage',
        { chat_id: Number(row.contact.botChatId), text: `${row.shop}\n\n${row.c.text}\n\n${OPT_OUT_HINT}` },
        this.fetchImpl,
      );
    } catch (err) {
      if (err instanceof TelegramApiError && err.permanent) {
        // 403 = the customer blocked the bot: treat it as an opt-out so no later campaign tries again.
        if (err.status === 403) {
          await this.dbs.withTenant(job.tenantId, (tx) =>
            tx.update(contacts).set({ marketingOptIn: false, marketingOptOutAt: new Date() }).where(eq(contacts.id, row.contact.id)),
          );
        }
        await this.settle(job, 'failed', err.description.slice(0, 200));
        return 'failed';
      }
      throw err;
    }
    await this.settle(job, 'sent');
    return 'sent';
  }

  /** The queue gave up after all retries. */
  async giveUp(job: CampaignJob, err: Error) {
    await this.settle(job, 'failed', err.message.slice(0, 200));
  }

  private async settle(job: CampaignJob, status: 'sent' | 'failed' | 'skipped', error?: string) {
    await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [d] = await tx
        .update(campaignDeliveries)
        .set({ status, error: error ?? null, sentAt: status === 'sent' ? new Date() : null })
        .where(and(eq(campaignDeliveries.id, job.deliveryId), eq(campaignDeliveries.status, 'pending')))
        .returning({ campaignId: campaignDeliveries.campaignId });
      if (!d) return;
      // The last pending delivery closes the campaign.
      const left = await tx
        .select({ id: campaignDeliveries.id })
        .from(campaignDeliveries)
        .where(and(eq(campaignDeliveries.campaignId, d.campaignId), eq(campaignDeliveries.status, 'pending')))
        .limit(1);
      if (left.length === 0) {
        await tx
          .update(campaigns)
          .set({ status: 'done', finishedAt: new Date() })
          .where(and(eq(campaigns.id, d.campaignId), eq(campaigns.status, 'sending')));
      }
    });
  }
}

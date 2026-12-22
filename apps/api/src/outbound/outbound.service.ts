import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { toMessageDto } from '../conversations/dto';
import { DbService } from '../db/db.service';
import { conversations, messages } from '../db/schema';
import { EventsService } from '../events/events.service';
import { CHANNEL_SENDERS, ChannelSenders } from '../channels/sender/channel-sender';
import { OutboundJob } from '../queue/queue.constants';

@Injectable()
export class OutboundService {
  private readonly log = new Logger(OutboundService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(CHANNEL_SENDERS) private readonly senders: ChannelSenders,
  ) {}

  /**
   * Send one saved message. Safe to retry: a message already marked sent is skipped.
   * Limitation: if the process dies after the channel accepted the message but before
   * we store the result, a retry sends it twice. Telegram offers no idempotency key.
   */
  async deliver(job: OutboundJob): Promise<'sent' | 'skipped'> {
    const row = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [m] = await tx.select().from(messages).where(eq(messages.id, job.messageId));
      if (!m) return null;
      const [c] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
      return c ? { m, c } : null;
    });
    if (!row) throw new Error(`message ${job.messageId} not found`);
    if (row.m.status !== 'pending') return 'skipped';

    const sender = this.senders[row.m.channel];
    if (!sender) throw new Error(`no sender configured for channel ${row.m.channel}`);

    const { externalMessageId } = await sender.send({
      connectionId: row.c.connectionId,
      externalChatId: row.c.externalChatId,
      text: row.m.text ?? '',
    });

    const [updated] = await this.dbs.withTenant(job.tenantId, (tx) =>
      tx
        .update(messages)
        .set({ status: 'sent', externalMessageId })
        .where(eq(messages.id, job.messageId))
        .returning(),
    );
    await this.events.publish(job.tenantId, {
      name: 'message:updated',
      data: { conversationId: updated.conversationId, message: toMessageDto(updated) },
    });
    return 'sent';
  }

  /** Called when all retries are used up. */
  async markFailed(job: OutboundJob): Promise<void> {
    const [updated] = await this.dbs.withTenant(job.tenantId, (tx) =>
      tx
        .update(messages)
        .set({ status: 'failed' })
        .where(eq(messages.id, job.messageId))
        .returning(),
    );
    if (!updated) return;
    this.log.error(`message ${job.messageId} failed permanently`);
    await this.events.publish(job.tenantId, {
      name: 'message:updated',
      data: { conversationId: updated.conversationId, message: toMessageDto(updated) },
    });
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, desc, eq, sql } from 'drizzle-orm';
import { toConversationDto } from '../conversations/dto';
import { DbService } from '../db/db.service';
import { agentConfigs, contacts, conversations, messages } from '../db/schema';
import { EventsService } from '../events/events.service';
import { enqueueAiReply } from '../queue/ai-enqueue';
import { AiJob } from '../queue/queue.constants';
import { AI_QUEUE_TOKEN } from '../queue/queue.module';

const BATCH = 100;

/**
 * Gives chats back to the AI after a quiet period. A shop opts in with
 * agent_configs.auto_return_minutes. "Quiet" means nobody wrote in the chat (customer or staff)
 * for that long. Chats on pause are never touched: pause is a deliberate "do not answer".
 */
@Injectable()
export class AutoReturnService {
  private readonly log = new Logger(AutoReturnService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(AI_QUEUE_TOKEN) private readonly aiQueue: Queue<AiJob>,
  ) {}

  /** One sweep. Returns how many chats went back to the AI. */
  async sweep(): Promise<number> {
    const res = await this.dbs.db.execute<{ tenant_id: string; conversation_id: string }>(
      sql`select * from list_auto_return_candidates(${BATCH})`,
    );
    let returned = 0;
    for (const row of res.rows) {
      try {
        if (await this.returnOne(row.tenant_id, row.conversation_id)) returned++;
      } catch (err) {
        // One bad chat must not stop the others; the next sweep tries again.
        this.log.error(`auto-return of ${row.conversation_id} failed: ${(err as Error).message}`);
      }
    }
    return returned;
  }

  private async returnOne(tenantId: string, conversationId: string): Promise<boolean> {
    const done = await this.dbs.withTenant(tenantId, async (tx) => {
      const [cfg] = await tx.select({ m: agentConfigs.autoReturnMinutes }).from(agentConfigs);
      if (!cfg?.m) return null;
      // Re-check under the row lock: a person may have written or changed the mode since the list was made.
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId)).for('update');
      if (!conv || conv.mode !== 'human' || !conv.lastMessageAt) return null;
      if (conv.lastMessageAt.getTime() > Date.now() - cfg.m * 60_000) return null;

      const [updated] = await tx
        .update(conversations)
        .set({ mode: 'ai', handoffReason: null, handoffAt: null })
        .where(eq(conversations.id, conversationId))
        .returning();
      const [contact] = await tx.select().from(contacts).where(eq(contacts.id, conv.contactId));
      // A customer message nobody answered: the AI picks it up now.
      const [last] = await tx
        .select({ id: messages.id, seq: messages.seq, direction: messages.direction })
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId)))
        .orderBy(desc(messages.seq))
        .limit(1);
      return { conversation: toConversationDto(updated, contact), unanswered: last?.direction === 'in' ? last : null };
    });
    if (!done) return false;

    await this.events.publish(tenantId, { name: 'conversation:updated', data: { conversation: done.conversation } });
    if (done.unanswered) await enqueueAiReply(this.aiQueue, tenantId, conversationId, done.unanswered);
    this.log.log(`chat ${conversationId} went back to the AI after a quiet period`);
    return true;
  }
}

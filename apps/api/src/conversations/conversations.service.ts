import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, asc, desc, eq, gt, lt, or, sql } from 'drizzle-orm';
import { ConversationMode } from '@chatmanager/shared';
import { decodeCursor, encodeCursor } from '../common/cursor';
import { DbService, Db } from '../db/db.service';
import { contacts, conversations, messages, users } from '../db/schema';
import { ConversationDto, EventsService, MessageDto } from '../events/events.service';
import { OutboundJob } from '../queue/queue.constants';
import { OUTBOUND_QUEUE_TOKEN } from '../queue/queue.module';
import { toConversationDto, toMessageDto } from './dto';

type ListCursor = [string, string]; // [lastMessageAt ISO, conversation id]
const isListCursor = (v: unknown): v is ListCursor =>
  Array.isArray(v) &&
  v.length === 2 &&
  typeof v[0] === 'string' &&
  !Number.isNaN(Date.parse(v[0])) &&
  typeof v[1] === 'string' &&
  /^[0-9a-f-]{36}$/i.test(v[1]);

@Injectable()
export class ConversationsService {
  private readonly log = new Logger(ConversationsService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly outbound: Queue<OutboundJob>,
  ) {}

  /** Inbox list, newest first, keyset-paginated (stable while new messages arrive). */
  async list(tenantId: string, limit: number, cursor?: string) {
    const after = cursor ? decodeCursor(cursor, isListCursor) : undefined;
    const rows = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .select({ c: conversations, contact: contacts })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .where(
          and(
            sql`${conversations.lastMessageAt} is not null`,
            after
              ? or(
                  lt(conversations.lastMessageAt, new Date(after[0])),
                  and(
                    eq(conversations.lastMessageAt, new Date(after[0])),
                    lt(conversations.id, after[1]),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
        .limit(limit + 1),
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => toConversationDto(r.c, r.contact)),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor([last.c.lastMessageAt!.toISOString(), last.c.id])
          : null,
    };
  }

  /**
   * Messages of one conversation in chronological order.
   * - no cursor: the latest page
   * - before=seq: older page (scroll up)
   * - after=seq: everything newer, oldest first (gap fill after a reconnect)
   */
  async messages(
    tenantId: string,
    conversationId: string,
    q: { limit: number; before?: number; after?: number },
  ) {
    if (q.before !== undefined && q.after !== undefined) {
      throw new BadRequestException('Use either before or after, not both');
    }
    return this.dbs.withTenant(tenantId, async (tx) => {
      await this.requireConversation(tx, conversationId);
      const forward = q.after !== undefined;
      const rows = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            q.before !== undefined ? lt(messages.seq, q.before) : undefined,
            q.after !== undefined ? gt(messages.seq, q.after) : undefined,
          ),
        )
        .orderBy(forward ? asc(messages.seq) : desc(messages.seq))
        .limit(q.limit + 1);
      const hasMore = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      if (!forward) page.reverse();
      return { items: page.map(toMessageDto), hasMore };
    });
  }

  /** The owner replies from the dashboard: save, switch to human mode, queue the send. */
  async send(tenantId: string, conversationId: string, text: string, clientKey?: string, sender?: { userId: string }) {
    const now = new Date();
    const result = await this.dbs.withTenant(tenantId, async (tx) => {
      const conv = await this.requireConversation(tx, conversationId);
      const [who] = sender ? await tx.select({ name: users.name }).from(users).where(eq(users.id, sender.userId)) : [];
      const [m] = await tx
        .insert(messages)
        .values({
          tenantId,
          conversationId,
          channel: conv.channel,
          direction: 'out',
          sentBy: 'agent',
          via: 'dashboard',
          sentByUserId: sender?.userId ?? null,
          sentByName: who?.name ?? null,
          status: 'pending',
          text,
          clientKey: clientKey ?? null,
          createdAt: now,
        })
        // A retry with the same key hits the unique index: nothing is inserted.
        .onConflictDoNothing({ target: [messages.tenantId, messages.conversationId, messages.clientKey] })
        .returning();
      if (!m) {
        const [existing] = await tx
          .select()
          .from(messages)
          .where(and(eq(messages.conversationId, conversationId), eq(messages.clientKey, clientKey!)));
        return { duplicate: existing };
      }
      // Human mode in the same transaction: an AI reply that is about to be
      // sent re-checks the mode and will see this.
      const [c] = await tx
        .update(conversations)
        .set({ mode: 'human', lastMessageAt: now, lastMessageText: text, unreadCount: 0 })
        .where(eq(conversations.id, conversationId))
        .returning();
      return { message: m, conversation: c };
    });
    // The same send was already accepted: return it as it is. Queue and events are not repeated.
    if ('duplicate' in result) return toMessageDto(result.duplicate!);
    const { message, conversation } = result;

    try {
      await this.outbound.add('send', { tenantId, messageId: message.id });
    } catch (err) {
      // Could not queue: do not leave the message "pending" forever.
      this.log.error(`enqueue failed: ${(err as Error).message}`);
      await this.dbs.withTenant(tenantId, (tx) =>
        tx.update(messages).set({ status: 'failed' }).where(eq(messages.id, message.id)),
      );
      throw new BadGatewayException('Could not queue the message');
    }

    const dto = toMessageDto(message);
    await this.publishConversation(tenantId, conversation.id, dto);
    return dto;
  }

  async setMode(tenantId: string, conversationId: string, mode: ConversationMode) {
    await this.dbs.withTenant(tenantId, async (tx) => {
      await this.requireConversation(tx, conversationId);
      await tx.update(conversations).set({ mode }).where(eq(conversations.id, conversationId));
    });
    return this.publishConversation(tenantId, conversationId);
  }

  async markRead(tenantId: string, conversationId: string) {
    await this.dbs.withTenant(tenantId, async (tx) => {
      await this.requireConversation(tx, conversationId);
      await tx
        .update(conversations)
        .set({ unreadCount: 0 })
        .where(eq(conversations.id, conversationId));
    });
    return this.publishConversation(tenantId, conversationId);
  }

  /** Reload the conversation and tell the tenant's dashboards (after commit). */
  private async publishConversation(
    tenantId: string,
    conversationId: string,
    newMessage?: MessageDto,
  ): Promise<ConversationDto> {
    const [row] = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .select({ c: conversations, contact: contacts })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .where(eq(conversations.id, conversationId)),
    );
    const dto = toConversationDto(row.c, row.contact);
    if (newMessage) {
      await this.events.publish(tenantId, {
        name: 'message:new',
        data: { conversationId, message: newMessage },
      });
    }
    await this.events.publish(tenantId, { name: 'conversation:updated', data: { conversation: dto } });
    return dto;
  }

  /** RLS already hides other tenants' rows, so "not yours" and "missing" are both 404. */
  private async requireConversation(tx: Db, id: string) {
    const [c] = await tx.select().from(conversations).where(eq(conversations.id, id));
    if (!c) throw new NotFoundException('Conversation not found');
    return c;
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { InboundMessage } from '@chatmanager/shared';
import { loadEnv } from '../config/env';
import { toConversationDto, toMessageDto } from '../conversations/dto';
import { DbService } from '../db/db.service';
import { contacts, conversations, messages } from '../db/schema';
import { ConversationDto, EventsService } from '../events/events.service';
import { enqueueAiReply } from '../queue/ai-enqueue';
import { AiJob, SttJob } from '../queue/queue.constants';
import { AI_QUEUE_TOKEN, STT_QUEUE_TOKEN } from '../queue/queue.module';

export interface IngestResult {
  status: 'saved' | 'duplicate' | 'unknown_connection';
  tenantId?: string;
  conversationId?: string;
}

@Injectable()
export class IngestService {
  private readonly log = new Logger(IngestService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(AI_QUEUE_TOKEN) private readonly aiQueue: Queue<AiJob>,
    @Inject(STT_QUEUE_TOKEN) private readonly sttQueue: Queue<SttJob>,
  ) {}

  /** Save one inbound message. Safe to call twice with the same message. */
  async ingest(msg: InboundMessage, raw?: unknown): Promise<IngestResult> {
    // 1. Which shop does this connection belong to? (SECURITY DEFINER function,
    //    needed because we have no tenant context yet.)
    const res = await this.dbs.db.execute<{ tenant_id: string | null }>(
      sql`select resolve_tenant(${msg.channel}, ${msg.connectionId}) as tenant_id`,
    );
    const tenantId = res.rows[0]?.tenant_id;
    if (!tenantId) {
      this.log.warn(`No tenant for ${msg.channel} connection ${msg.connectionId}`);
      return { status: 'unknown_connection' };
    }

    // 2. Everything else runs inside the tenant's RLS scope, in one transaction.
    const result = await this.dbs.withTenant(tenantId, async (tx) => {
      const [contact] = await tx
        .insert(contacts)
        .values({
          tenantId,
          channel: msg.channel,
          externalUserId: msg.from.externalUserId,
          name: msg.from.name,
        })
        .onConflictDoUpdate({
          target: [contacts.tenantId, contacts.channel, contacts.externalUserId],
          set: { name: sql`coalesce(excluded.name, ${contacts.name})` },
        })
        .returning();

      const [conv] = await tx
        .insert(conversations)
        .values({
          tenantId,
          channel: msg.channel,
          externalChatId: msg.externalChatId,
          connectionId: msg.connectionId,
          contactId: contact.id,
        })
        .onConflictDoUpdate({
          target: [conversations.tenantId, conversations.channel, conversations.externalChatId],
          set: { contactId: contact.id, connectionId: msg.connectionId }, // also refreshes the connection used to reply
        })
        .returning();

      const inserted = await tx
        .insert(messages)
        .values({
          tenantId,
          conversationId: conv.id,
          channel: msg.channel,
          externalMessageId: msg.externalMessageId,
          direction: 'in',
          sentBy: 'customer',
          status: 'received',
          text: msg.text,
          attachments: attachmentsOf(msg),
          raw: raw ?? null,
          createdAt: msg.sentAt,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted.length === 0) {
        // A retry of a message we already have. Return the stored one so the caller
        // can still make sure its AI job exists (the first attempt may have died before that).
        const [existing] = await tx
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.channel, msg.channel),
              eq(messages.externalMessageId, msg.externalMessageId),
            ),
          );
        return { status: 'duplicate' as const, conv, message: toMessageDto(existing), conversation: null };
      }

      const [updatedConv] = await tx
        .update(conversations)
        .set({
          lastMessageAt: msg.sentAt,
          lastMessageText: msg.text ?? (msg.voice ? '[voice]' : '[attachment]'),
          unreadCount: sql`${conversations.unreadCount} + 1`,
        })
        .where(eq(conversations.id, conv.id))
        .returning();

      return {
        status: 'saved' as const,
        conv: updatedConv,
        message: toMessageDto(inserted[0]),
        conversation: toConversationDto(updatedConv, contact),
      };
    });

    // 3. After the commit: tell dashboards, then ask the AI to answer.
    if (result.status === 'saved') {
      await this.events.publish(tenantId, {
        name: 'message:new',
        data: { conversationId: result.conv.id, message: result.message },
      });
      await this.events.publish(tenantId, {
        name: 'conversation:updated',
        data: { conversation: result.conversation as ConversationDto },
      });
    }
    // Throws when the queue is down, so the inbound job is retried (and lands here as a duplicate).
    if (msg.voice && msg.text === undefined && loadEnv().STT_ENABLED) {
      // A voice message: transcribe first, the STT worker hands over to the AI when done.
      // Same job id for a retried webhook, so one message never gets two transcriptions.
      await this.sttQueue.add('transcribe', { tenantId, messageId: result.message.id }, { jobId: `stt-${result.message.id}` });
    } else if (result.conv.mode === 'ai') {
      await enqueueAiReply(this.aiQueue, tenantId, result.conv.id, result.message);
    }

    return { status: result.status, tenantId, conversationId: result.conv.id };
  }

  /**
   * The shop owner answered from their own Telegram app. Telegram already delivered it,
   * so this only records it: message out/agent, chat switched to human mode. No queue,
   * no AI job, no owner notification (the owner is in the chat themselves; this is not a handoff).
   */
  async ingestOwnerReply(msg: InboundMessage, raw?: unknown): Promise<IngestResult> {
    const res = await this.dbs.db.execute<{ tenant_id: string | null }>(
      sql`select resolve_tenant(${msg.channel}, ${msg.connectionId}) as tenant_id`,
    );
    const tenantId = res.rows[0]?.tenant_id;
    if (!tenantId) {
      this.log.warn(`No tenant for ${msg.channel} connection ${msg.connectionId}`);
      return { status: 'unknown_connection' };
    }

    const result = await this.dbs.withTenant(tenantId, async (tx) => {
      // msg.from is the customer (chat.id), never the owner.
      const [contact] = await tx
        .insert(contacts)
        .values({ tenantId, channel: msg.channel, externalUserId: msg.from.externalUserId, name: msg.from.name })
        .onConflictDoUpdate({
          target: [contacts.tenantId, contacts.channel, contacts.externalUserId],
          set: { name: sql`coalesce(excluded.name, ${contacts.name})` },
        })
        .returning();

      // The owner may be the first to write: then the chat is created already in human mode.
      await tx
        .insert(conversations)
        .values({
          tenantId,
          channel: msg.channel,
          externalChatId: msg.externalChatId,
          connectionId: msg.connectionId,
          contactId: contact.id,
          mode: 'human',
        })
        .onConflictDoUpdate({
          target: [conversations.tenantId, conversations.channel, conversations.externalChatId],
          set: { contactId: contact.id, connectionId: msg.connectionId },
        });
      // Row lock: serialises with an AI reply that is about to be saved (it re-checks the mode under the same lock).
      const [conv] = await tx
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            eq(conversations.channel, msg.channel),
            eq(conversations.externalChatId, msg.externalChatId),
          ),
        )
        .for('update');

      const inserted = await tx
        .insert(messages)
        .values({
          tenantId,
          conversationId: conv.id,
          channel: msg.channel,
          externalMessageId: msg.externalMessageId,
          direction: 'out',
          sentBy: 'agent',
          via: 'channel_app',
          status: 'sent',
          text: msg.text,
          attachments: attachmentsOf(msg),
          raw: raw ?? null,
          createdAt: msg.sentAt,
        })
        .onConflictDoNothing()
        .returning();
      // A retry of an update we already recorded: nothing to change (the mode may have been given back to the AI since).
      if (inserted.length === 0) return { status: 'duplicate' as const, conv };

      const [updatedConv] = await tx
        .update(conversations)
        .set({
          mode: 'human',
          lastMessageAt: msg.sentAt,
          lastMessageText: msg.text ?? (msg.voice ? '[voice]' : '[attachment]'),
          unreadCount: 0,
        })
        .where(eq(conversations.id, conv.id))
        .returning();
      return {
        status: 'saved' as const,
        conv: updatedConv,
        message: toMessageDto(inserted[0]),
        conversation: toConversationDto(updatedConv, contact),
      };
    });

    if (result.status === 'saved') {
      await this.events.publish(tenantId, {
        name: 'message:new',
        data: { conversationId: result.conv.id, message: result.message },
      });
      await this.events.publish(tenantId, {
        name: 'conversation:updated',
        data: { conversation: result.conversation as ConversationDto },
      });
    }
    return { status: result.status, tenantId, conversationId: result.conv.id };
  }
}

/** Images/files as sent, plus the voice note (type 'voice') so the STT worker can fetch it. */
function attachmentsOf(msg: InboundMessage) {
  const list: unknown[] = [...(msg.attachments ?? [])];
  if (msg.voice) list.push({ type: 'voice', ref: msg.voice.fileRef, durationSec: msg.voice.durationSec });
  return list.length ? list : null;
}

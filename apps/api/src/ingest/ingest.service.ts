import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { InboundMessage } from '@chatmanager/shared';
import { toConversationDto, toMessageDto } from '../conversations/dto';
import { DbService } from '../db/db.service';
import { contacts, conversations, messages } from '../db/schema';
import { EventsService } from '../events/events.service';
import { eq } from 'drizzle-orm';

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
      const contactRow = contact;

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
        .returning({ id: conversations.id });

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
          attachments: msg.attachments ?? null,
          raw: raw ?? null,
          createdAt: msg.sentAt,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted.length === 0) {
        return { status: 'duplicate' as const, tenantId, conversationId: conv.id };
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
        tenantId,
        conversationId: conv.id,
        message: toMessageDto(inserted[0]),
        conversation: toConversationDto(updatedConv, contactRow),
      };
    });

    // Push to dashboards only after the transaction committed.
    if (result.status === 'saved') {
      await this.events.publish(tenantId, {
        name: 'message:new',
        data: { conversationId: result.conversationId, message: result.message },
      });
      await this.events.publish(tenantId, {
        name: 'conversation:updated',
        data: { conversation: result.conversation },
      });
      return { status: 'saved', tenantId, conversationId: result.conversationId };
    }
    return result;
  }
}

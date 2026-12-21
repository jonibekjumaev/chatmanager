import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { InboundMessage } from '@chatmanager/shared';
import { DbService } from '../db/db.service';
import { contacts, conversations, messages } from '../db/schema';
import { and, eq } from 'drizzle-orm';

export interface IngestResult {
  status: 'saved' | 'duplicate' | 'unknown_connection';
  tenantId?: string;
  conversationId?: string;
}

@Injectable()
export class IngestService {
  private readonly log = new Logger(IngestService.name);

  constructor(private readonly dbs: DbService) {}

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
    return this.dbs.withTenant(tenantId, async (tx) => {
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
        .returning({ id: contacts.id });

      const [conv] = await tx
        .insert(conversations)
        .values({
          tenantId,
          channel: msg.channel,
          externalChatId: msg.externalChatId,
          contactId: contact.id,
        })
        .onConflictDoUpdate({
          target: [conversations.tenantId, conversations.channel, conversations.externalChatId],
          set: { contactId: contact.id }, // no-op update so RETURNING gives the row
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
          text: msg.text,
          attachments: msg.attachments ?? null,
          raw: raw ?? null,
          createdAt: msg.sentAt,
        })
        .onConflictDoNothing()
        .returning({ id: messages.id });

      if (inserted.length === 0) {
        return { status: 'duplicate', tenantId, conversationId: conv.id } as const;
      }

      await tx
        .update(conversations)
        .set({
          lastMessageAt: msg.sentAt,
          lastMessageText: msg.text ?? (msg.voice ? '[voice]' : '[attachment]'),
          unreadCount: sql`${conversations.unreadCount} + 1`,
        })
        .where(and(eq(conversations.id, conv.id)));

      return { status: 'saved', tenantId, conversationId: conv.id } as const;
    });
  }
}

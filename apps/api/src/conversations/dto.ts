import { conversations, contacts, messages } from '../db/schema';
import type { ConversationDto, MessageDto } from '../events/events.service';

type MessageRow = typeof messages.$inferSelect;
type ConversationRow = typeof conversations.$inferSelect;
type ContactRow = typeof contacts.$inferSelect;

/** Public shape of a message. Deliberately leaves out `raw` (platform payload) and tenantId. */
export function toMessageDto(m: MessageRow): MessageDto {
  return {
    id: m.id,
    seq: m.seq,
    conversationId: m.conversationId,
    direction: m.direction,
    sentBy: m.sentBy,
    text: m.text,
    transcript: m.transcript,
    attachments: m.attachments,
    status: m.status,
    failReason: m.failReason,
    via: m.via,
    sentByName: m.sentByName,
    createdAt: m.createdAt.toISOString(),
  };
}

export function toConversationDto(c: ConversationRow, contact: ContactRow): ConversationDto {
  return {
    id: c.id,
    channel: c.channel,
    mode: c.mode,
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    lastMessageText: c.lastMessageText,
    unreadCount: c.unreadCount,
    contact: { id: contact.id, name: contact.name, phone: contact.phone },
  };
}

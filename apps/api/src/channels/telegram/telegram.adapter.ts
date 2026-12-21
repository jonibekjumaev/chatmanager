import { InboundMessage, InboundMessageSchema } from '@chatmanager/shared';

/** Subset of Telegram's Update that we use. Unknown fields are ignored. */
interface TgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}
interface TgBusinessMessage {
  message_id: number;
  business_connection_id?: string;
  from?: TgUser;
  chat: { id: number };
  date: number;
  text?: string;
  caption?: string;
  voice?: { file_id: string; duration?: number };
  photo?: { file_id: string }[];
  document?: { file_id: string };
}
export interface TelegramUpdate {
  update_id: number;
  business_message?: TgBusinessMessage;
}

/**
 * Convert a Telegram update into the common InboundMessage.
 * Returns null for updates we deliberately ignore (not a business message,
 * or a message written by the shop owner rather than the customer).
 */
export function telegramToInbound(update: TelegramUpdate): InboundMessage | null {
  const m = update.business_message;
  if (!m || !m.business_connection_id || !m.from) return null;

  // In a business chat, chat.id is the customer's user id. A message whose
  // sender is someone else is the owner typing from their own app.
  // (Whether those arrive at all is an open question in the architecture doc.)
  if (m.from.id !== m.chat.id) return null;

  const attachments: NonNullable<InboundMessage['attachments']> = [];
  const largestPhoto = m.photo?.at(-1);
  if (largestPhoto) attachments.push({ type: 'image', ref: largestPhoto.file_id });
  if (m.document) attachments.push({ type: 'file', ref: m.document.file_id });

  const name = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || undefined;

  return InboundMessageSchema.parse({
    channel: 'telegram',
    connectionId: m.business_connection_id,
    externalChatId: String(m.chat.id),
    externalMessageId: String(m.message_id),
    from: { externalUserId: String(m.from.id), name, username: m.from.username },
    text: m.text ?? m.caption,
    voice: m.voice ? { fileRef: m.voice.file_id, durationSec: m.voice.duration } : undefined,
    attachments: attachments.length ? attachments : undefined,
    sentAt: new Date(m.date * 1000),
  });
}

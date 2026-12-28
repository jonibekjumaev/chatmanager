import { InboundMessage, InboundMessageSchema } from '@chatmanager/shared';

/** Subset of Telegram's Update that we use. Unknown fields are ignored. */
interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}
interface TgBusinessMessage {
  message_id: number;
  business_connection_id?: string;
  from?: TgUser;
  /** Set when OUR bot sent this message on behalf of the business account. */
  sender_business_bot?: TgUser;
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
  /** Plain bot chat. Only used by the dev-only TELEGRAM_DEV_PLAIN_CONNECTION mode. */
  message?: Omit<TgBusinessMessage, 'business_connection_id'> & { chat: { id: number; type?: string } };
}

export type TelegramClassified =
  | { kind: 'customer'; message: InboundMessage }
  /** The shop owner typed this in their own Telegram app. `message.from` is the customer (chat.id), not the owner. */
  | { kind: 'owner'; message: InboundMessage }
  | { kind: 'ignore'; reason: 'not_business' | 'own_bot_echo' };

/**
 * Sort a Telegram update into: a customer message, a reply the owner typed
 * in the Telegram app, or something to ignore.
 *
 * In a business chat chat.id is the customer's user id. When from.id differs,
 * the business account sent it: with sender_business_bot it was our bot (already
 * saved when we sent it), without it the owner typed it on their phone.
 */
export function telegramToInbound(update: TelegramUpdate, devPlainConnectionId?: string): TelegramClassified {
  // Dev only: a private chat with the bot counts as a customer chat of the shop with this connection id.
  if (devPlainConnectionId && update.message && !update.business_message) {
    const p = update.message;
    if (p.from && !p.from.is_bot && p.from.id === p.chat.id && (p.chat.type ?? 'private') === 'private') {
      return telegramToInbound(
        { update_id: update.update_id, business_message: { ...p, business_connection_id: devPlainConnectionId } },
      );
    }
    return { kind: 'ignore', reason: 'not_business' };
  }
  const m = update.business_message;
  if (!m || !m.business_connection_id || !m.from) return { kind: 'ignore', reason: 'not_business' };

  const fromCustomer = m.from.id === m.chat.id;
  if (!fromCustomer && m.sender_business_bot) return { kind: 'ignore', reason: 'own_bot_echo' };

  const attachments: NonNullable<InboundMessage['attachments']> = [];
  const largestPhoto = m.photo?.at(-1);
  if (largestPhoto) attachments.push({ type: 'image', ref: largestPhoto.file_id });
  if (m.document) attachments.push({ type: 'file', ref: m.document.file_id });

  // For an owner message the contact is still the customer (chat.id), never the owner.
  const name = fromCustomer ? [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || undefined : undefined;

  const message = InboundMessageSchema.parse({
    channel: 'telegram',
    connectionId: m.business_connection_id,
    externalChatId: String(m.chat.id),
    externalMessageId: String(m.message_id),
    from: fromCustomer
      ? { externalUserId: String(m.from.id), name, username: m.from.username }
      : { externalUserId: String(m.chat.id) },
    text: m.text ?? m.caption,
    voice: m.voice ? { fileRef: m.voice.file_id, durationSec: m.voice.duration } : undefined,
    attachments: attachments.length ? attachments : undefined,
    sentAt: new Date(m.date * 1000),
  });
  return { kind: fromCustomer ? 'customer' : 'owner', message };
}

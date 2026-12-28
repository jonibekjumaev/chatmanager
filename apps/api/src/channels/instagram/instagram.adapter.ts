import { InboundMessage, InboundMessageSchema } from '@chatmanager/shared';

/** The part of Meta's Instagram webhook we use. Unknown fields are ignored. */
export interface InstagramMessagingEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    attachments?: { type?: string; payload?: { url?: string } }[];
  };
}
export interface InstagramWebhookBody {
  object?: string;
  entry?: { id?: string; messaging?: InstagramMessagingEvent[] }[];
}
/** What the webhook enqueues: one customer event of one account. */
export interface InstagramJobPayload {
  accountId: string;
  event: InstagramMessagingEvent;
}

/** Split a webhook body into single events, dropping everything that is not a customer message. */
export function instagramEvents(body: InstagramWebhookBody): InstagramJobPayload[] {
  if (body.object !== 'instagram') return [];
  const out: InstagramJobPayload[] = [];
  for (const entry of body.entry ?? []) {
    if (!entry.id) continue;
    for (const event of entry.messaging ?? []) {
      const m = event.message;
      // Echoes are our own sends (or the owner typing in the Instagram app); deleted/unsent messages have no content.
      if (!m?.mid || m.is_echo || m.is_deleted || !event.sender?.id) continue;
      // A message sent by the shop itself (sender = the account) is never a customer.
      if (event.sender.id === entry.id) continue;
      out.push({ accountId: entry.id, event });
    }
  }
  return out;
}

export function instagramToInbound(p: InstagramJobPayload): InboundMessage | null {
  const { event, accountId } = p;
  const m = event.message;
  if (!m?.mid || !event.sender?.id) return null;
  const attachments: NonNullable<InboundMessage['attachments']> = [];
  for (const a of m.attachments ?? []) {
    const url = a.payload?.url;
    // Shares, stories, reels and the like carry no useful file: only real images/files are kept.
    if (!url) continue;
    attachments.push({ type: a.type === 'image' ? 'image' : 'file', ref: url });
  }
  const text = m.text?.trim() ? m.text : undefined;
  if (text === undefined && attachments.length === 0) return null;
  return InboundMessageSchema.parse({
    channel: 'instagram',
    connectionId: accountId,
    externalChatId: event.sender.id,
    externalMessageId: m.mid,
    from: { externalUserId: event.sender.id },
    text,
    attachments: attachments.length ? attachments : undefined,
    // Meta sends milliseconds; fall back to now when missing.
    sentAt: new Date(event.timestamp && event.timestamp > 0 ? event.timestamp : Date.now()),
  });
}

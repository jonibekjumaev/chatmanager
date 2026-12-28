import { z } from 'zod';
import { ChannelSchema } from './channel';

/**
 * The one message shape every channel adapter produces.
 * Nothing after the adapter knows which channel a message came from.
 */
export const InboundMessageSchema = z
  .object({
    channel: ChannelSchema,
    /** Telegram business_connection_id or Instagram account id. Resolves the tenant. */
    connectionId: z.string().min(1),
    /** Telegram chat id or Instagram-scoped user id. */
    externalChatId: z.string().min(1),
    /** Used for idempotency (unique per channel). */
    externalMessageId: z.string().min(1),
    from: z.object({
      externalUserId: z.string().min(1),
      name: z.string().optional(),
      username: z.string().optional(),
    }),
    text: z.string().optional(),
    voice: z
      .object({ fileRef: z.string().min(1), durationSec: z.number().nonnegative().optional() })
      .optional(),
    attachments: z
      .array(z.object({ type: z.enum(['image', 'file']), ref: z.string().min(1) }))
      .optional(),
    sentAt: z.coerce.date(),
  })
  .refine((m) => m.text !== undefined || m.voice !== undefined || (m.attachments?.length ?? 0) > 0, {
    message: 'message must have text, voice or attachments',
  });
export type InboundMessage = z.infer<typeof InboundMessageSchema>;

/** A reply the system sends back through a channel adapter (text only). */
export const OutboundMessageSchema = z.object({
  channel: ChannelSchema,
  connectionId: z.string().min(1),
  externalChatId: z.string().min(1),
  text: z.string().min(1),
});
export type OutboundMessage = z.infer<typeof OutboundMessageSchema>;

import { z } from 'zod';

/** Channels the product supports. Telegram goes live first, Instagram after Meta review. */
export const ChannelSchema = z.enum(['telegram', 'instagram']);
export type Channel = z.infer<typeof ChannelSchema>;

/** Who controls a conversation: AI answers, a human answers, or nobody answers. */
export const ConversationModeSchema = z.enum(['ai', 'human', 'paused']);
export type ConversationMode = z.infer<typeof ConversationModeSchema>;

/** Who wrote a message. */
export const SentBySchema = z.enum(['customer', 'ai', 'agent']);
export type SentBy = z.infer<typeof SentBySchema>;

export const DirectionSchema = z.enum(['in', 'out']);
export type Direction = z.infer<typeof DirectionSchema>;

/** How the owner hears about a new lead. 'call' is a stub in the MVP. */
export const NotifyChannelSchema = z.enum(['telegram', 'call']);
export type NotifyChannel = z.infer<typeof NotifyChannelSchema>;

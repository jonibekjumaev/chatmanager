export interface OutboundTarget {
  connectionId: string;
  externalChatId: string;
  text: string;
}

/** One implementation per channel. Returns the channel's id for the sent message. */
export interface ChannelSender {
  send(target: OutboundTarget): Promise<{ externalMessageId: string }>;
}

export const CHANNEL_SENDERS = Symbol('CHANNEL_SENDERS');
export type ChannelSenders = Record<string, ChannelSender>;

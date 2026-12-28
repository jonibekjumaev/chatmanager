export interface OutboundTarget {
  tenantId: string;
  /** Who wrote it: Instagram allows a person to answer later than the AI (human agent tag). */
  sentBy: string;
  /** When the customer last wrote in this chat (opens the Instagram reply window). */
  lastInboundAt: Date | null;
  connectionId: string;
  externalChatId: string;
  text: string;
}

/** Retrying cannot help (window closed, token revoked): fail the message now and say why. */
export class PermanentSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentSendError';
  }
}

/** One implementation per channel. Returns the channel's id for the sent message. */
export interface ChannelSender {
  send(target: OutboundTarget): Promise<{ externalMessageId: string }>;
}

export const CHANNEL_SENDERS = Symbol('CHANNEL_SENDERS');
export type ChannelSenders = Record<string, ChannelSender>;

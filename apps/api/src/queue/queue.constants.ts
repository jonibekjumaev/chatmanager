export const INBOUND_QUEUE = 'inbound';
export const OUTBOUND_QUEUE = 'outbound';
export const AI_QUEUE = 'ai-reply';
export const EMBED_QUEUE = 'embed-products';
export const NOTIFY_QUEUE = 'owner-notify';
export const STT_QUEUE = 'stt';
export const CAMPAIGN_QUEUE = 'campaign';

export interface InboundJob {
  channel: 'telegram' | 'instagram';
  /** Raw platform payload. Parsing happens in the worker, never in the webhook. */
  update: unknown;
}

/** Send one already-saved outbound message through its channel. */
export interface OutboundJob {
  tenantId: string;
  messageId: string;
}

/** Generate an AI reply to the customer message with this `seq`. */
export interface AiJob {
  tenantId: string;
  conversationId: string;
  /** seq of the customer message that triggered this job; newer messages supersede it. */
  triggerSeq: number;
}

/** Embed every product of this shop whose text changed since it was last embedded. */
export interface EmbedJob {
  tenantId: string;
}

/** Deliver one row of `owner_notifications` to the shop owner. */
export interface NotifyJob {
  tenantId: string;
  notificationId: string;
}

/** Transcribe the voice message `messageId`, then hand the conversation to the AI. */
export interface SttJob {
  tenantId: string;
  messageId: string;
}

/** Send one campaign message to one customer (a row of campaign_deliveries). */
export interface CampaignJob {
  tenantId: string;
  deliveryId: string;
}

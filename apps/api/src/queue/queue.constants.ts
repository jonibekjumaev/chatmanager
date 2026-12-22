export const INBOUND_QUEUE = 'inbound';
export const OUTBOUND_QUEUE = 'outbound';
export const AI_QUEUE = 'ai-reply';

export interface InboundJob {
  channel: 'telegram';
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

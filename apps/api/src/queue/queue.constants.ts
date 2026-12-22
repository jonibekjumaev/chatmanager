export const INBOUND_QUEUE = 'inbound';
export const OUTBOUND_QUEUE = 'outbound';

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

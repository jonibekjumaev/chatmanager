export const INBOUND_QUEUE = 'inbound';
export interface InboundJob {
  channel: 'telegram';
  /** Raw platform payload. Parsing happens in the worker, never in the webhook. */
  update: unknown;
}

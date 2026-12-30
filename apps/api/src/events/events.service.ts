import { Inject, Injectable, Logger } from '@nestjs/common';
import IORedis from 'ioredis';
import { REDIS } from '../queue/queue.module';

export const EVENTS_CHANNEL = 'cm:events';

export type RealtimeEvent =
  | { name: 'message:new'; data: { conversationId: string; message: MessageDto } }
  | { name: 'message:updated'; data: { conversationId: string; message: MessageDto } }
  | { name: 'conversation:updated'; data: { conversation: ConversationDto } }
  | { name: 'lead:new'; data: { lead: LeadDto } }
  | { name: 'lead:updated'; data: { lead: LeadDto } }
  | { name: 'ai:typing'; data: { conversationId: string } }
  | { name: 'membership:removed'; data: { membershipId: string } }
  | { name: 'notify:failed'; data: { kind: string; refId: string; reason: string } };

export interface LeadDto {
  id: string;
  conversationId: string | null;
  name: string;
  phone: string;
  productId: string | null;
  note: string | null;
  status: string;
  createdAt: string;
}

export interface MessageDto {
  id: string;
  seq: number;
  conversationId: string;
  direction: string;
  sentBy: string;
  text: string | null;
  transcript: string | null;
  attachments: unknown;
  status: string;
  /** Why an outbound message failed (null otherwise). */
  failReason: string | null;
  /** dashboard | channel_app for human replies, null otherwise. */
  via: string | null;
  /** Name of the staff member who wrote a dashboard reply (null for everything else). */
  sentByName: string | null;
  createdAt: string;
}
export interface ConversationDto {
  id: string;
  channel: string;
  mode: string;
  lastMessageAt: string | null;
  lastMessageText: string | null;
  unreadCount: number;
  contact: { id: string; name: string | null; phone: string | null };
}

export interface EventEnvelope {
  tenantId: string;
  event: RealtimeEvent;
}

/**
 * Fan-out between processes. The worker and any API instance publish to Redis;
 * every API instance subscribes and pushes to its own Socket.IO clients.
 * This is the "Redis adapter" from the architecture doc, and it also covers
 * events produced by the worker, which has no sockets of its own.
 *
 * Call publish() only AFTER the database transaction has committed.
 * A failed publish must never fail the request: the database is the source
 * of truth and clients fill the gap on reconnect.
 */
@Injectable()
export class EventsService {
  private readonly log = new Logger(EventsService.name);
  constructor(@Inject(REDIS) private readonly redis: IORedis) {}

  async publish(tenantId: string, event: RealtimeEvent): Promise<void> {
    try {
      const envelope: EventEnvelope = { tenantId, event };
      await this.redis.publish(EVENTS_CHANNEL, JSON.stringify(envelope));
    } catch (err) {
      this.log.warn(`publish failed: ${(err as Error).message}`);
    }
  }
}

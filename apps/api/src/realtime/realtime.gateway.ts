import { Inject, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import IORedis from 'ioredis';
import type { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { loadEnv } from '../config/env';
import { EVENTS_CHANNEL, EventEnvelope } from '../events/events.service';
import { REDIS } from '../queue/queue.module';

export const tenantRoom = (tenantId: string) => `tenant:${tenantId}`;

interface SocketData {
  tenantId: string;
  userId: string;
  membershipId: string;
  exp: number;
}

/**
 * Real-time push. The socket is only a fast notice: the database is the source
 * of truth, and clients fill any gap over REST (`messages?after=<seq>`).
 *
 * - Authenticated with the same JWT as REST, sent in the handshake `auth.token`.
 * - A socket joins exactly one room, taken from the token, never from the client.
 * - Clients cannot send events that do anything; replies go over REST.
 */
@WebSocketGateway({ cors: { origin: loadEnv().DASHBOARD_ORIGIN, credentials: true } })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy {
  private readonly log = new Logger(RealtimeGateway.name);
  private subscriber?: IORedis;
  @WebSocketServer() private server!: Server;

  constructor(
    private readonly auth: AuthService,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  afterInit(server: Server) {
    server.use(async (socket, next) => {
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      if (typeof token !== 'string') return next(new Error('unauthorized'));
      try {
        const { ctx, exp } = await this.auth.verify(token);
        socket.data = { tenantId: ctx.tenantId, userId: ctx.userId, membershipId: ctx.membershipId, exp } satisfies SocketData;
        next();
      } catch {
        next(new Error('unauthorized'));
      }
    });

    this.subscriber = this.redis.duplicate();
    this.subscriber.on('message', (_channel, raw) => this.dispatch(raw));
    this.subscriber.subscribe(EVENTS_CHANNEL).catch((e) => this.log.error(`subscribe: ${e.message}`));
  }

  handleConnection(socket: Socket) {
    const { tenantId, exp } = socket.data as SocketData;
    void socket.join(tenantRoom(tenantId));
    // The token can expire while the socket lives on: cut it off at expiry.
    // The client reconnects with a fresh token and fills the gap over REST.
    const ms = exp * 1000 - Date.now();
    const timer = setTimeout(() => socket.disconnect(true), Math.max(ms, 0));
    timer.unref();
    socket.on('disconnect', () => clearTimeout(timer));
  }

  private dispatch(raw: string) {
    try {
      const { tenantId, event } = JSON.parse(raw) as EventEnvelope;
      if (typeof tenantId !== 'string' || !event?.name) return;
      if (event.name === 'membership:removed') {
        // Not for the browser: close that person's open sockets.
        const { membershipId } = event.data as { membershipId: string };
        for (const sock of this.server.sockets.sockets.values()) {
          if ((sock.data as SocketData).membershipId === membershipId) sock.disconnect(true);
        }
        return;
      }
      this.server.to(tenantRoom(tenantId)).emit(event.name, event.data);
    } catch (e) {
      this.log.warn(`bad event: ${(e as Error).message}`);
    }
  }

  async onModuleDestroy() {
    await this.subscriber?.quit();
  }
}

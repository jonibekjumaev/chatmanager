import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { NotifyChannelSchema } from '@chatmanager/shared';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { Roles, RolesGuard } from '../auth/roles';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { loadEnv } from '../config/env';
import { DbService } from '../db/db.service';
import { ownerNotifications, tenants } from '../db/schema';
import { normalizeUzPhone } from '../leads/phone';
import { NotifyJob } from '../queue/queue.constants';
import { NOTIFY_QUEUE_TOKEN } from '../queue/queue.module';
import { dispatchNotification, recordNotification } from './outbox';
import { OwnerLinkService } from './owner-link.service';

const Body_ = z
  .object({
    channel: NotifyChannelSchema.optional(),
    /** Any common Uzbek format; stored as +998XXXXXXXXX. null removes it. */
    phone: z.string().trim().max(30).nullable().optional(),
  })
  .strict()
  .refine((b) => b.channel !== undefined || b.phone !== undefined, { message: 'Nothing to change' });
const HistoryQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

function ownerOnly(a: AuthContext) {
  if (a.role !== 'owner') throw new ForbiddenException('Only the owner can change notification settings');
}

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner') // settings pages: owner only, reading included
@Controller('notify-settings')
export class NotifySettingsController {
  private readonly log = new Logger(NotifySettingsController.name);

  constructor(
    private readonly dbs: DbService,
    private readonly link: OwnerLinkService,
    @Inject(NOTIFY_QUEUE_TOKEN) private readonly queue: Queue<NotifyJob>,
  ) {}

  @Get()
  async get(@Auth() a: AuthContext) {
    return this.view(a.tenantId);
  }

  @Patch()
  async patch(@Auth() a: AuthContext, @Body(new ZodPipe(Body_)) body: z.infer<typeof Body_>) {
    ownerOnly(a);
    let phone: string | null | undefined;
    if (body.phone !== undefined) {
      if (body.phone === null || body.phone === '') phone = null;
      else {
        phone = normalizeUzPhone(body.phone);
        if (!phone) throw new BadRequestException('Phone number is not a valid Uzbek number');
      }
    }
    const current = await this.view(a.tenantId);
    const nextChannel = body.channel ?? current.channel;
    const nextPhone = phone === undefined ? current.phone : phone;
    // The call is a stub for now, but the setting must already make sense for when it is real.
    if (nextChannel === 'call' && !nextPhone) {
      throw new BadRequestException('Add a phone number before choosing phone calls');
    }
    await this.dbs.withTenant(a.tenantId, (tx) =>
      tx
        .update(tenants)
        .set({
          ...(body.channel ? { notifyChannel: body.channel } : {}),
          ...(phone !== undefined ? { ownerPhone: phone } : {}),
        })
        .where(eq(tenants.id, a.tenantId)),
    );
    return this.view(a.tenantId);
  }

  /** Returns a t.me link; opening it and pressing Start connects the owner's chat. */
  @Post('telegram-link')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  async telegramLink(@Auth() a: AuthContext) {
    ownerOnly(a);
    const link = await this.link.issue(a.tenantId);
    if (!link) throw new ServiceUnavailableException('The Telegram bot username is not configured on the server');
    return link;
  }

  @Delete('telegram')
  @HttpCode(200)
  async disconnect(@Auth() a: AuthContext) {
    ownerOnly(a);
    await this.dbs.withTenant(a.tenantId, (tx) =>
      tx.update(tenants).set({ ownerTelegramChatId: null }).where(eq(tenants.id, a.tenantId)),
    );
    return this.view(a.tenantId);
  }

  /** "Send me a test message": same path as a real lead, so it proves the whole chain. */
  @Post('test')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(202)
  async test(@Auth() a: AuthContext) {
    ownerOnly(a);
    if (!loadEnv().TELEGRAM_BOT_TOKEN) throw new ServiceUnavailableException('The Telegram bot is not configured on the server');
    const v = await this.view(a.tenantId);
    if (!v.telegramConnected) throw new ConflictException('Connect your Telegram first');
    // refId is unique per press so repeated tests are not collapsed into one.
    const refId = `test-${Date.now()}`;
    const { id } = await this.dbs.withTenant(a.tenantId, (tx) => recordNotification(tx, a.tenantId, 'test', refId));
    await dispatchNotification(this.queue, a.tenantId, id, this.log);
    return { notificationId: id };
  }

  /** Recent notifications and whether each one reached the owner. */
  @Get('history')
  async history(@Auth() a: AuthContext, @Query(new ZodPipe(HistoryQuery)) q: z.infer<typeof HistoryQuery>) {
    const rows = await this.dbs.withTenant(a.tenantId, (tx) =>
      tx.select().from(ownerNotifications).orderBy(desc(ownerNotifications.createdAt)).limit(q.limit),
    );
    return {
      items: rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        status: n.status,
        channel: n.channel,
        attempts: n.attempts,
        lastError: n.lastError,
        createdAt: n.createdAt.toISOString(),
        sentAt: n.sentAt?.toISOString() ?? null,
      })),
    };
  }

  private async view(tenantId: string) {
    const [t] = await this.dbs.withTenant(tenantId, (tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)));
    const env = loadEnv();
    return {
      channel: t.notifyChannel as 'telegram' | 'call',
      phone: t.ownerPhone,
      telegramConnected: t.ownerTelegramChatId !== null,
      botConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
      canLink: Boolean(env.TELEGRAM_BOT_USERNAME),
    };
  }
}

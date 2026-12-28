import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { loadEnv } from '../config/env';
import { INBOUND_QUEUE_TOKEN } from '../queue/queue.module';
import { InboundJob } from '../queue/queue.constants';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The webhook only verifies and enqueues, so Telegram gets 200 fast.
 * All parsing and database work happens in the worker.
 */
@SkipThrottle() // Telegram's own IPs must never be rate limited; the secret header protects this route.
@Controller('webhooks')
export class TelegramWebhookController {
  private readonly secret = loadEnv().TELEGRAM_WEBHOOK_SECRET;

  constructor(@Inject(INBOUND_QUEUE_TOKEN) private readonly queue: Queue<InboundJob>) {}

  @Post('telegram')
  @HttpCode(200)
  async handle(
    @Headers('x-telegram-bot-api-secret-token') token: string | undefined,
    @Body() update: { update_id?: number },
  ) {
    if (!token || !safeEqual(token, this.secret)) throw new UnauthorizedException();
    await this.queue.add(
      'telegram',
      { channel: 'telegram', update },
      // Telegram retries with the same update_id; same jobId = no duplicate job.
      update.update_id !== undefined ? { jobId: `tg-${update.update_id}` } : undefined,
    );
    return { ok: true };
  }
}

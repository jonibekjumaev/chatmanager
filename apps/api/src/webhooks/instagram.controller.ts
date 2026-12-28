import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Query,
  RawBodyRequest,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { instagramEvents, InstagramWebhookBody } from '../channels/instagram/instagram.adapter';
import { loadEnv } from '../config/env';
import { InboundJob } from '../queue/queue.constants';
import { INBOUND_QUEUE_TOKEN } from '../queue/queue.module';

/** HMAC-SHA256 of the raw body with the app secret, as Meta sends it in X-Hub-Signature-256. */
export function signatureOk(raw: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!raw || !header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(raw).digest();
  const given = Buffer.from(header.slice(7), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Like the Telegram webhook it only verifies and enqueues. The signature is checked on the exact
 * bytes Meta sent (rawBody), so a forged request cannot inject messages into a shop's inbox.
 */
@SkipThrottle()
@Controller('webhooks')
export class InstagramWebhookController {
  constructor(@Inject(INBOUND_QUEUE_TOKEN) private readonly queue: Queue<InboundJob>) {}

  /** Meta's one-time subscription check: echo hub.challenge when the verify token matches. */
  @Get('instagram')
  verify(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    const expected = loadEnv().INSTAGRAM_VERIFY_TOKEN;
    if (!expected) throw new ServiceUnavailableException('Instagram is not configured');
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (mode !== 'subscribe' || a.length !== b.length || !timingSafeEqual(a, b) || !challenge) throw new ForbiddenException();
    return challenge; // Meta wants the bare challenge string
  }

  @Post('instagram')
  @HttpCode(200)
  async handle(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') sig?: string) {
    const secret = loadEnv().INSTAGRAM_APP_SECRET;
    if (!secret) throw new ServiceUnavailableException('Instagram is not configured');
    if (!signatureOk(req.rawBody, sig, secret)) throw new UnauthorizedException();

    const events = instagramEvents(req.body as InstagramWebhookBody);
    // Same message id = same job id: Meta retries must not create duplicates.
    await Promise.all(
      events.map((e) => this.queue.add('instagram', { channel: 'instagram', update: e }, { jobId: `ig-${e.event.message!.mid}` })),
    );
    return { ok: true };
  }
}

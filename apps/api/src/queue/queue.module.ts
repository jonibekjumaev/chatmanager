import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { loadEnv } from '../config/env';
import {
  CAMPAIGN_QUEUE,
  CampaignJob,
  AI_QUEUE,
  AiJob,
  EMBED_QUEUE,
  EmbedJob,
  INBOUND_QUEUE,
  InboundJob,
  NOTIFY_QUEUE,
  NotifyJob,
  OUTBOUND_QUEUE,
  OutboundJob,
  STT_QUEUE,
  SttJob,
} from './queue.constants';

export const REDIS = Symbol('REDIS');
export const INBOUND_QUEUE_TOKEN = Symbol('INBOUND_QUEUE');
export const OUTBOUND_QUEUE_TOKEN = Symbol('OUTBOUND_QUEUE');
export const AI_QUEUE_TOKEN = Symbol('AI_QUEUE');
export const EMBED_QUEUE_TOKEN = Symbol('EMBED_QUEUE');
export const NOTIFY_QUEUE_TOKEN = Symbol('NOTIFY_QUEUE');
export const STT_QUEUE_TOKEN = Symbol('STT_QUEUE');
export const CAMPAIGN_QUEUE_TOKEN = Symbol('CAMPAIGN_QUEUE');

const jobOptions = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 1000 },
  removeOnComplete: 1000,
  // Failed jobs are kept: this is our dead-letter store.
  removeOnFail: false,
};

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      useFactory: () => new IORedis(loadEnv().REDIS_URL, { maxRetriesPerRequest: null }),
    },
    {
      provide: INBOUND_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<InboundJob>(INBOUND_QUEUE, { connection: redis, defaultJobOptions: jobOptions }),
    },
    {
      provide: OUTBOUND_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<OutboundJob>(OUTBOUND_QUEUE, { connection: redis, defaultJobOptions: jobOptions }),
    },
    {
      provide: AI_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<AiJob>(AI_QUEUE, {
          connection: redis,
          // Fewer attempts than other queues: each retry costs LLM tokens. When they
          // run out the worker hands the conversation to a human.
          defaultJobOptions: { ...jobOptions, attempts: 3, backoff: { type: 'exponential', delay: 3000 } },
        }),
    },
    {
      provide: EMBED_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<EmbedJob>(EMBED_QUEUE, { connection: redis, defaultJobOptions: jobOptions }),
    },
    {
      provide: NOTIFY_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<NotifyJob>(NOTIFY_QUEUE, {
          connection: redis,
          // The owner must hear about a lead: retry for about an hour (1s, 2s, ... 30 min) before giving up.
          defaultJobOptions: { ...jobOptions, attempts: 10, backoff: { type: 'exponential', delay: 2000 } },
        }),
    },
    {
      provide: STT_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<SttJob>(STT_QUEUE, {
          connection: redis,
          defaultJobOptions: { ...jobOptions, attempts: 4, backoff: { type: 'exponential', delay: 2000 } },
        }),
    },
    {
      provide: CAMPAIGN_QUEUE_TOKEN,
      inject: [REDIS],
      useFactory: (redis: IORedis) =>
        new Queue<CampaignJob>(CAMPAIGN_QUEUE, {
          connection: redis,
          // Rate limits (429) are common in bulk sends: wait longer between tries.
          defaultJobOptions: { ...jobOptions, attempts: 5, backoff: { type: 'exponential', delay: 5000 } },
        }),
    },
  ],
  exports: [REDIS, INBOUND_QUEUE_TOKEN, OUTBOUND_QUEUE_TOKEN, AI_QUEUE_TOKEN, EMBED_QUEUE_TOKEN, NOTIFY_QUEUE_TOKEN, STT_QUEUE_TOKEN, CAMPAIGN_QUEUE_TOKEN],
})
export class QueueModule implements OnModuleDestroy {
  constructor(
    @Inject(INBOUND_QUEUE_TOKEN) private readonly inbound: Queue,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly outbound: Queue,
    @Inject(AI_QUEUE_TOKEN) private readonly ai: Queue,
    @Inject(EMBED_QUEUE_TOKEN) private readonly embed: Queue,
    @Inject(NOTIFY_QUEUE_TOKEN) private readonly notify: Queue,
    @Inject(STT_QUEUE_TOKEN) private readonly stt: Queue,
    @Inject(CAMPAIGN_QUEUE_TOKEN) private readonly campaign: Queue,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}
  async onModuleDestroy() {
    await Promise.all([this.inbound.close(), this.outbound.close(), this.ai.close(), this.embed.close(), this.notify.close(), this.stt.close(), this.campaign.close()]);
    this.redis.disconnect();
  }
}

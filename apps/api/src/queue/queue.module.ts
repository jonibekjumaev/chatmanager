import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { loadEnv } from '../config/env';
import {
  AI_QUEUE,
  AiJob,
  EMBED_QUEUE,
  EmbedJob,
  INBOUND_QUEUE,
  InboundJob,
  OUTBOUND_QUEUE,
  OutboundJob,
} from './queue.constants';

export const REDIS = Symbol('REDIS');
export const INBOUND_QUEUE_TOKEN = Symbol('INBOUND_QUEUE');
export const OUTBOUND_QUEUE_TOKEN = Symbol('OUTBOUND_QUEUE');
export const AI_QUEUE_TOKEN = Symbol('AI_QUEUE');
export const EMBED_QUEUE_TOKEN = Symbol('EMBED_QUEUE');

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
  ],
  exports: [REDIS, INBOUND_QUEUE_TOKEN, OUTBOUND_QUEUE_TOKEN, AI_QUEUE_TOKEN, EMBED_QUEUE_TOKEN],
})
export class QueueModule implements OnModuleDestroy {
  constructor(
    @Inject(INBOUND_QUEUE_TOKEN) private readonly inbound: Queue,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly outbound: Queue,
    @Inject(AI_QUEUE_TOKEN) private readonly ai: Queue,
    @Inject(EMBED_QUEUE_TOKEN) private readonly embed: Queue,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}
  async onModuleDestroy() {
    await Promise.all([this.inbound.close(), this.outbound.close(), this.ai.close(), this.embed.close()]);
    this.redis.disconnect();
  }
}

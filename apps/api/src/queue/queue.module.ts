import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { loadEnv } from '../config/env';
import { INBOUND_QUEUE, InboundJob, OUTBOUND_QUEUE, OutboundJob } from './queue.constants';

export const REDIS = Symbol('REDIS');
export const INBOUND_QUEUE_TOKEN = Symbol('INBOUND_QUEUE');
export const OUTBOUND_QUEUE_TOKEN = Symbol('OUTBOUND_QUEUE');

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
  ],
  exports: [REDIS, INBOUND_QUEUE_TOKEN, OUTBOUND_QUEUE_TOKEN],
})
export class QueueModule implements OnModuleDestroy {
  constructor(
    @Inject(INBOUND_QUEUE_TOKEN) private readonly inbound: Queue,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly outbound: Queue,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}
  async onModuleDestroy() {
    await Promise.all([this.inbound.close(), this.outbound.close()]);
    this.redis.disconnect();
  }
}

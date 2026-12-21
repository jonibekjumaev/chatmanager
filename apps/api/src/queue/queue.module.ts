import { Global, Module, OnModuleDestroy, Inject } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { loadEnv } from '../config/env';
import { INBOUND_QUEUE, InboundJob } from './queue.constants';

export const REDIS = Symbol('REDIS');
export const INBOUND_QUEUE_TOKEN = Symbol('INBOUND_QUEUE');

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
        new Queue<InboundJob>(INBOUND_QUEUE, {
          connection: redis,
          defaultJobOptions: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: 1000,
            // Failed jobs are kept: this is our dead-letter store.
            removeOnFail: false,
          },
        }),
    },
  ],
  exports: [REDIS, INBOUND_QUEUE_TOKEN],
})
export class QueueModule implements OnModuleDestroy {
  constructor(
    @Inject(INBOUND_QUEUE_TOKEN) private readonly queue: Queue,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}
  async onModuleDestroy() {
    await this.queue.close();
    this.redis.disconnect();
  }
}

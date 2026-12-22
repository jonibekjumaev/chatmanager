import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, Module } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { DbModule } from './db/db.module';
import { EventsModule } from './events/events.module';
import { OutboundModule } from './outbound/outbound.module';
import { OutboundService } from './outbound/outbound.service';
import { QueueModule } from './queue/queue.module';
import { IngestModule } from './ingest/ingest.module';
import { IngestService } from './ingest/ingest.service';
import { telegramToInbound, TelegramUpdate } from './channels/telegram/telegram.adapter';
import { INBOUND_QUEUE, InboundJob, OUTBOUND_QUEUE, OutboundJob } from './queue/queue.constants';
import { loadEnv } from './config/env';

@Module({ imports: [DbModule, QueueModule, EventsModule, IngestModule, OutboundModule] })
class WorkerModule {}

/** Separate process from the API: same codebase, no HTTP server. */
async function bootstrap() {
  const log = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  const ingest = app.get(IngestService);
  const outbound = app.get(OutboundService);
  const connection = new IORedis(loadEnv().REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<InboundJob>(
    INBOUND_QUEUE,
    async (job) => {
      const update = job.data.update as TelegramUpdate;
      const msg = telegramToInbound(update);
      if (!msg) return { status: 'ignored' };
      return ingest.ingest(msg, update);
    },
    { connection, concurrency: 5 },
  );
  worker.on('failed', (job, err) => log.error(`job ${job?.id} failed: ${err.message}`));

  const outboundWorker = new Worker<OutboundJob>(
    OUTBOUND_QUEUE,
    (job) => outbound.deliver(job.data),
    { connection, concurrency: 5 },
  );
  outboundWorker.on('failed', (job, err) => {
    log.error(`outbound ${job?.id} failed: ${err.message}`);
    // Out of retries: tell the dashboard the message did not go out.
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      outbound.markFailed(job.data).catch((e) => log.error(`markFailed: ${e.message}`));
    }
  });
  log.log('worker started');

  const stop = async () => {
    await Promise.all([worker.close(), outboundWorker.close()]);
    connection.disconnect();
    await app.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
void bootstrap();

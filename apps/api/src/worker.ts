import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, Module } from '@nestjs/common';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { DbModule } from './db/db.module';
import { IngestModule } from './ingest/ingest.module';
import { IngestService } from './ingest/ingest.service';
import { telegramToInbound, TelegramUpdate } from './channels/telegram/telegram.adapter';
import { INBOUND_QUEUE, InboundJob } from './queue/queue.constants';
import { loadEnv } from './config/env';

@Module({ imports: [DbModule, IngestModule] })
class WorkerModule {}

/** Separate process from the API: same codebase, no HTTP server. */
async function bootstrap() {
  const log = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  const ingest = app.get(IngestService);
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
  log.log('worker started');

  const stop = async () => {
    await worker.close();
    connection.disconnect();
    await app.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
void bootstrap();

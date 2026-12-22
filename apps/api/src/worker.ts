import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DynamicModule, Logger, Module } from '@nestjs/common';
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
import { CatalogSearchModule } from './catalog/catalog-search.module';
import { EmbeddingService } from './catalog/embedding/embedding.service';
import { AgentModule } from './agent/agent.module';
import { AgentService } from './agent/agent.service';
import {
  AI_QUEUE,
  AiJob,
  EMBED_QUEUE,
  EmbedJob,
  INBOUND_QUEUE,
  InboundJob,
  OUTBOUND_QUEUE,
  OutboundJob,
} from './queue/queue.constants';
import { loadEnv } from './config/env';

const aiEnabled = loadEnv().AI_ENABLED;
const embeddingsEnabled = loadEnv().EMBEDDINGS_ENABLED;
@Module({
  imports: [
    DbModule,
    QueueModule,
    EventsModule,
    IngestModule,
    OutboundModule,
    CatalogSearchModule,
    // Only load the AI agent (and its Anthropic client) when it is switched on.
    ...(aiEnabled ? [AgentModule as DynamicModule | typeof AgentModule] : []),
  ],
})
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

  let aiWorker: Worker<AiJob> | undefined;
  if (aiEnabled) {
    const agent = app.get(AgentService);
    aiWorker = new Worker<AiJob>(AI_QUEUE, (job) => agent.reply(job.data), { connection, concurrency: 5 });
    aiWorker.on('failed', (job, err) => {
      log.error(`ai ${job?.id} failed: ${err.message}`);
      // Out of retries: do not leave the customer waiting, give the chat to a human.
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        agent.handleFailure(job.data, err).catch((e) => log.error(`handleFailure: ${e.message}`));
      }
    });
    log.log('AI reply worker started');
  }

  let embedWorker: Worker<EmbedJob> | undefined;
  if (embeddingsEnabled) {
    const embeddings = app.get(EmbeddingService);
    // One at a time: embedding is rate-limited by the provider and the job is idempotent anyway.
    embedWorker = new Worker<EmbedJob>(EMBED_QUEUE, (job) => embeddings.embedStale(job.data.tenantId), { connection, concurrency: 1 });
    embedWorker.on('failed', (job, err) => log.error(`embed ${job?.id} failed: ${err.message}`));
    log.log('embedding worker started');
  }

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
    await Promise.all([worker.close(), outboundWorker.close(), aiWorker?.close(), embedWorker?.close()]);
    connection.disconnect();
    await app.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
void bootstrap();

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DynamicModule, Logger, Module } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { DbModule } from './db/db.module';
import { EventsModule } from './events/events.module';
import { OutboundModule } from './outbound/outbound.module';
import { OutboundService } from './outbound/outbound.service';
import { QueueModule } from './queue/queue.module';
import { IngestModule } from './ingest/ingest.module';
import { IngestService } from './ingest/ingest.service';
import { instagramToInbound, InstagramJobPayload } from './channels/instagram/instagram.adapter';
import { telegramToInbound, TelegramUpdate } from './channels/telegram/telegram.adapter';
import { CatalogSearchModule } from './catalog/catalog-search.module';
import { EmbeddingService } from './catalog/embedding/embedding.service';
import { AgentModule } from './agent/agent.module';
import { AgentService } from './agent/agent.service';
import { AutoReturnService } from './agent/auto-return.service';
import {
  AI_QUEUE,
  AiJob,
  EMBED_QUEUE,
  EmbedJob,
  INBOUND_QUEUE,
  InboundJob,
  NOTIFY_QUEUE,
  NotifyJob,
  OUTBOUND_QUEUE,
  CAMPAIGN_QUEUE,
  CampaignJob,
  OutboundJob,
  STT_QUEUE,
  SttJob,
} from './queue/queue.constants';
import { CrmModule } from './crm/crm.module';
import { CampaignsService } from './crm/campaigns.service';
import { CustomerOptInService } from './crm/optin.service';
import { SttModule } from './stt/stt.module';
import { SttService } from './stt/stt.service';
import { loadEnv } from './config/env';
import { NotificationsModule } from './notifications/notifications.module';
import { OwnerNotifier } from './notifications/owner-notifier.service';
import { BusinessConnectionModule } from './channels/telegram/business-connection.module';
import { BusinessConnectionService } from './channels/telegram/business-connection.service';
import { PhoneVerificationModule } from './accounts/phone-verification.module';
import { PhoneVerificationService } from './accounts/phone-verification.service';
import { OwnerLinkService } from './notifications/owner-link.service';

const aiEnabled = loadEnv().AI_ENABLED;
const embeddingsEnabled = loadEnv().EMBEDDINGS_ENABLED;
const sttEnabled = loadEnv().STT_ENABLED;
@Module({
  imports: [
    DbModule,
    QueueModule,
    EventsModule,
    IngestModule,
    OutboundModule,
    NotificationsModule,
    CrmModule,
    PhoneVerificationModule,
    BusinessConnectionModule,
    CatalogSearchModule,
    // Only load the AI agent (and its Anthropic client) when it is switched on.
    ...(sttEnabled ? [SttModule] : []),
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
  const notifier = app.get(OwnerNotifier);
  const ownerLink = app.get(OwnerLinkService);
  const customerOptIn = app.get(CustomerOptInService);
  const phoneVerification = app.get(PhoneVerificationService);
  const businessConnection = app.get(BusinessConnectionService);
  const campaigns = app.get(CampaignsService);
  const connection = new IORedis(loadEnv().REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<InboundJob>(
    INBOUND_QUEUE,
    async (job) => {
      if (job.data.channel === 'instagram') {
        const msg = instagramToInbound(job.data.update as InstagramJobPayload);
        if (!msg) return { status: 'ignored' };
        return ingest.ingest(msg, job.data.update);
      }
      const update = job.data.update as TelegramUpdate;
      // "/start <token>" from the owner connects their chat for notifications.
      if (await ownerLink.tryHandle(update)) return { status: 'owner_link' };
      // The owner connected (or disconnected) our bot in Telegram Business settings.
      if (await businessConnection.tryHandle(update)) return { status: 'business_connection' };
      // "/start c_<token>" and "/stop" from a customer's private chat with the bot (marketing consent).
      if (await customerOptIn.tryHandle(update)) return { status: 'customer_optin' };
      // "/start v_<token>" and the shared contact: phone verification for sign-up.
      if (await phoneVerification.tryHandle(update)) return { status: 'phone_verification' };
      const c = telegramToInbound(update, loadEnv().TELEGRAM_DEV_PLAIN_CONNECTION);
      if (c.kind === 'customer') return ingest.ingest(c.message, update);
      // Debug-log the raw update: whether the owner's own messages reach the bot at all
      // still has to be confirmed against real Telegram (see README).
      log.debug(`telegram ${c.kind === 'owner' ? 'owner message' : `ignored (${c.reason})`}: ${JSON.stringify(update)}`);
      if (c.kind === 'owner') return ingest.ingestOwnerReply(c.message, update);
      return { status: 'ignored' };
    },
    { connection, concurrency: 5 },
  );
  worker.on('failed', (job, err) => log.error(`job ${job?.id} failed: ${err.message}`));

  let aiWorker: Worker<AiJob> | undefined;
  let autoReturnTimer: ReturnType<typeof setInterval> | undefined;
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
    // Chats in human mode that went quiet go back to the AI (only for shops that turned it on).
    const autoReturn = app.get(AutoReturnService);
    autoReturnTimer = setInterval(() => {
      autoReturn.sweep().then(
        (n) => n > 0 && log.log(`${n} chat(s) went back to the AI`),
        (e) => log.error(`auto-return sweep failed: ${e.message}`),
      );
    }, 60_000);
    autoReturnTimer.unref();
  }

  let embedWorker: Worker<EmbedJob> | undefined;
  if (embeddingsEnabled) {
    const embeddings = app.get(EmbeddingService);
    // One at a time: embedding is rate-limited by the provider and the job is idempotent anyway.
    embedWorker = new Worker<EmbedJob>(EMBED_QUEUE, (job) => embeddings.embedStale(job.data.tenantId), { connection, concurrency: 1 });
    embedWorker.on('failed', (job, err) => log.error(`embed ${job?.id} failed: ${err.message}`));
    log.log('embedding worker started');
    // Backfill: products added before embeddings were turned on (or by another model) get their vectors now.
    const embedQueue = new Queue<EmbedJob>(EMBED_QUEUE, { connection });
    embeddings
      .tenantsNeedingEmbeddings()
      .then(async (ids) => {
        for (const tenantId of ids) await embedQueue.add('embed', { tenantId }, { removeOnComplete: true, removeOnFail: 100 });
        if (ids.length) log.log(`embedding backfill queued for ${ids.length} shop(s)`);
      })
      .catch((e) => log.error(`embedding backfill failed: ${e.message}`))
      .finally(() => embedQueue.close());
  }

  let sttWorker: Worker<SttJob> | undefined;
  if (sttEnabled) {
    const stt = app.get(SttService);
    // Audio download + transcription: slow and billed per minute, so only a few at a time.
    sttWorker = new Worker<SttJob>(STT_QUEUE, (job) => stt.process(job.data), { connection, concurrency: 3 });
    sttWorker.on('failed', (job, err) => {
      log.error(`stt ${job?.id} failed: ${err.message}`);
      // Out of retries: answer without the transcript instead of leaving the customer waiting.
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        stt.giveUp(job.data).catch((e) => log.error(`stt giveUp: ${e.message}`));
      }
    });
    log.log('voice transcription worker started');
  }

  // Campaign messages: Telegram allows about 30 messages per second for a bot overall; stay well under.
  const campaignWorker = new Worker<CampaignJob>(CAMPAIGN_QUEUE, (job) => campaigns.deliver(job.data), {
    connection,
    concurrency: 5,
    limiter: { max: 15, duration: 1000 },
  });
  campaignWorker.on('failed', (job, err) => {
    log.error(`campaign ${job?.id} failed: ${err.message}`);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      campaigns.giveUp(job.data, err).catch((e) => log.error(`campaign giveUp: ${e.message}`));
    }
  });

  const outboundWorker = new Worker<OutboundJob>(
    OUTBOUND_QUEUE,
    (job) => outbound.deliver(job.data),
    { connection, concurrency: 5 },
  );
  outboundWorker.on('failed', (job, err) => {
    log.error(`outbound ${job?.id} failed: ${err.message}`);
    // Out of retries: tell the dashboard the message did not go out.
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      outbound.markFailed(job.data, err.message).catch((e) => log.error(`markFailed: ${e.message}`));
    }
  });
  const notifyWorker = new Worker<NotifyJob>(NOTIFY_QUEUE, (job) => notifier.deliver(job.data), {
    connection,
    concurrency: 5,
  });
  notifyWorker.on('failed', (job, err) => {
    log.error(`notify ${job?.id} failed: ${err.message}`);
    // Out of retries: the notification row says "failed" and the dashboard is told.
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      notifier.markFailed(job.data, err).catch((e) => log.error(`markFailed: ${e.message}`));
    }
  });
  // Safety net: queue notifications whose job was lost (Redis was down, worker crashed).
  const sweeper = setInterval(() => {
    notifier.sweep().then(
      (n) => n > 0 && log.warn(`re-queued ${n} stuck owner notification(s)`),
      (e) => log.error(`sweep failed: ${e.message}`),
    );
  }, 60_000);
  sweeper.unref();
  log.log('worker started');

  const stop = async () => {
    clearInterval(sweeper);
    if (autoReturnTimer) clearInterval(autoReturnTimer);
    await Promise.all([worker.close(), outboundWorker.close(), notifyWorker.close(), aiWorker?.close(), embedWorker?.close(), sttWorker?.close(), campaignWorker.close()]);
    connection.disconnect();
    await app.close();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
void bootstrap();

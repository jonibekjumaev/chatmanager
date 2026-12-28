import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { loadEnv } from '../config/env';
import { TelegramApiError } from '../channels/telegram-api';
import { toConversationDto, toMessageDto } from '../conversations/dto';
import { DbService } from '../db/db.service';
import { contacts, conversations, messages } from '../db/schema';
import { EventsService } from '../events/events.service';
import { enqueueAiReply } from '../queue/ai-enqueue';
import { AiJob, SttJob } from '../queue/queue.constants';
import { AI_QUEUE_TOKEN } from '../queue/queue.module';
import { STT_CLIENT, SttClient, SttError } from './stt.client';
import { FileDownloader, VOICE_DOWNLOADER } from './telegram-file';

export const MAX_TRANSCRIPT_CHARS = 4000;

export interface VoiceAttachment {
  type: 'voice';
  ref: string;
  durationSec?: number;
}
export type SttResult = { status: 'transcribed' | 'skipped' | 'already_done' | 'gone' };

@Injectable()
export class SttService {
  private readonly log = new Logger(SttService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(AI_QUEUE_TOKEN) private readonly aiQueue: Queue<AiJob>,
    @Inject(STT_CLIENT) private readonly stt: SttClient,
    @Inject(VOICE_DOWNLOADER) private readonly download: FileDownloader,
  ) {}

  /**
   * Transcribe one voice message and then let the AI answer. Retryable failures throw (the queue
   * retries); permanent ones (too long, bad audio) fall through to the AI without a transcript.
   */
  async process(job: SttJob): Promise<SttResult> {
    const env = loadEnv();
    const row = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [m] = await tx.select().from(messages).where(eq(messages.id, job.messageId));
      return m;
    });
    if (!row) return { status: 'gone' };

    if (row.transcript) {
      // A retry after the transcript was saved: only the hand-over to the AI is missing.
      await this.handOver(job);
      return { status: 'already_done' };
    }

    const voice = (Array.isArray(row.attachments) ? row.attachments : []).find(
      (a): a is VoiceAttachment => (a as VoiceAttachment)?.type === 'voice',
    );
    if (!voice) {
      await this.handOver(job);
      return { status: 'skipped' };
    }
    if (voice.durationSec !== undefined && voice.durationSec > env.STT_MAX_SECONDS) {
      this.log.log(`voice ${row.id} is ${voice.durationSec}s (> ${env.STT_MAX_SECONDS}s): not transcribed`);
      await this.handOver(job);
      return { status: 'skipped' };
    }

    let text: string;
    try {
      const file = await this.download(voice.ref, env.STT_MAX_BYTES);
      text = await this.stt.transcribe({ audio: file.data, filename: file.filename, mimeType: file.mimeType });
    } catch (err) {
      if (isPermanent(err)) {
        this.log.warn(`voice ${row.id} cannot be transcribed: ${(err as Error).message}`);
        await this.handOver(job);
        return { status: 'skipped' };
      }
      throw err; // retry
    }

    const transcript = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TRANSCRIPT_CHARS);
    if (!transcript) {
      // Silence or noise: nothing to show; the AI will ask the customer to write.
      await this.handOver(job);
      return { status: 'skipped' };
    }

    const saved = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [m] = await tx.update(messages).set({ transcript }).where(eq(messages.id, row.id)).returning();
      // The conversation list shows "[voice]" until we know what was said.
      const [conv] = await tx
        .update(conversations)
        .set({ lastMessageText: `🎤 ${transcript.slice(0, 200)}` })
        .where(sql`${conversations.id} = ${row.conversationId} and ${conversations.lastMessageText} = '[voice]'`)
        .returning();
      const [c] = conv ? await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)) : [];
      return { message: m, conversation: conv && c ? toConversationDto(conv, c) : null };
    });
    await this.events.publish(job.tenantId, {
      name: 'message:updated',
      data: { conversationId: row.conversationId, message: toMessageDto(saved.message) },
    });
    if (saved.conversation) {
      await this.events.publish(job.tenantId, { name: 'conversation:updated', data: { conversation: saved.conversation } });
    }
    await this.handOver(job);
    return { status: 'transcribed' };
  }

  /** The queue gave up: answer without a transcript, so the customer is not left waiting. */
  async giveUp(job: SttJob): Promise<void> {
    await this.handOver(job);
  }

  /** Let the AI answer, if the chat is still in AI mode. */
  private async handOver(job: SttJob): Promise<void> {
    const target = await this.dbs.withTenant(job.tenantId, async (tx) => {
      const [m] = await tx.select().from(messages).where(eq(messages.id, job.messageId));
      if (!m) return null;
      const [c] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
      return c && c.mode === 'ai' ? { conversationId: c.id, id: m.id, seq: m.seq } : null;
    });
    if (target) await enqueueAiReply(this.aiQueue, job.tenantId, target.conversationId, target);
  }
}

function isPermanent(err: unknown): boolean {
  if (err instanceof SttError) return err.permanent;
  if (err instanceof TelegramApiError) return err.permanent;
  return false;
}

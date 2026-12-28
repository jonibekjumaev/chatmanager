import { Queue } from 'bullmq';
import { loadEnv } from '../config/env';
import { AiJob } from './queue.constants';

/**
 * Ask the AI to answer the customer message `messageId` (sequence number `seq`).
 * Debounced: every customer message schedules a job, and only the job of the newest message
 * answers (older ones see themselves superseded). The same message id never makes two jobs.
 */
export async function enqueueAiReply(
  queue: Queue<AiJob>,
  tenantId: string,
  conversationId: string,
  message: { id: string; seq: number },
): Promise<void> {
  const env = loadEnv();
  if (!env.AI_ENABLED) return;
  await queue.add(
    'reply',
    { tenantId, conversationId, triggerSeq: message.seq },
    { delay: env.AI_DEBOUNCE_MS, jobId: `ai-${message.id}` },
  );
}

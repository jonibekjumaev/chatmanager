import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { toConversationDto, toMessageDto } from '../conversations/dto';
import { Db, DbService } from '../db/db.service';
import { agentConfigs, contacts, conversations, messages } from '../db/schema';
import { EventsService } from '../events/events.service';
import { LLM_CLIENT, LlmClient, LlmMessage, LlmUsage } from '../llm/llm.client';
import { AiJob, NotifyJob, OutboundJob } from '../queue/queue.constants';
import { NOTIFY_QUEUE_TOKEN, OUTBOUND_QUEUE_TOKEN } from '../queue/queue.module';
import { dispatchNotification, recordNotification } from '../notifications/outbox';
import { ProductSearchService } from '../catalog/search.service';
import { toLlmHistory } from './history';
import { buildSystemPrompt, PLATFORM_PROMPT_VERSION } from './prompt';
import { TOOL_DEFINITIONS, ToolExecutor } from './tools';

export const AGENT_OPTIONS = Symbol('AGENT_OPTIONS');
export interface AgentOptions {
  historyLimit: number;
  maxSteps: number;
  maxTokens: number;
}

export type AiResult =
  | { status: 'replied'; messageId: string }
  | { status: 'skipped'; reason: 'not_ai_mode' | 'superseded' | 'already_answered' | 'no_config' | 'no_message' }
  | { status: 'dropped'; reason: 'mode_changed' | 'superseded' | 'already_answered' }
  | { status: 'handed_off'; reason: string };

/**
 * Produces the AI reply for one conversation (architecture doc, flow 2).
 *
 * Race safety: a human may take over, or the customer may write again, while the
 * model is thinking. So the reply is only saved inside a transaction that locks the
 * conversation row and re-checks both. Anything else is dropped, never sent.
 */
@Injectable()
export class AgentService {
  private readonly log = new Logger(AgentService.name);

  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(LLM_CLIENT) private readonly llm: LlmClient,
    @Inject(OUTBOUND_QUEUE_TOKEN) private readonly outbound: Queue<OutboundJob>,
    @Inject(AGENT_OPTIONS) private readonly opts: AgentOptions,
    private readonly search: ProductSearchService,
    @Inject(NOTIFY_QUEUE_TOKEN) private readonly notifyQueue: Queue<NotifyJob>,
  ) {}

  async reply(job: AiJob): Promise<AiResult> {
    const { tenantId, conversationId, triggerSeq } = job;

    // 1. Should we answer at all? Load what the answer needs in one transaction.
    const start = await this.dbs.withTenant(tenantId, async (tx) => {
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
      if (!conv) return { skip: 'no_message' as const };
      if (conv.mode !== 'ai') return { skip: 'not_ai_mode' as const };
      const stale = await this.staleReason(tx, conversationId, triggerSeq);
      if (stale) return { skip: stale };
      const [config] = await tx.select().from(agentConfigs).where(eq(agentConfigs.tenantId, tenantId));
      if (!config) return { skip: 'no_config' as const };
      const rows = await tx
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(desc(messages.seq))
        .limit(this.opts.historyLimit);
      return { config, history: toLlmHistory(rows.reverse()) };
    });
    if (start.skip !== undefined) {
      if (start.skip === 'no_config') this.log.warn(`tenant ${tenantId} has no agent config; not answering`);
      return { status: 'skipped', reason: start.skip };
    }
    if (start.history.length === 0) return { status: 'skipped', reason: 'no_message' };

    await this.events.publish(tenantId, { name: 'ai:typing', data: { conversationId } });

    // 2. Run the model, with tools, until it produces the final text.
    const state = { handedOff: false, handoffReason: '' };
    const tools = new ToolExecutor(this.dbs, this.events, { tenantId, conversationId }, {
      handoff: async (reason) => {
        await this.handoff(tenantId, conversationId, reason);
        state.handedOff = true;
        state.handoffReason = reason;
      },
      notifyOwner: (id) => dispatchNotification(this.notifyQueue, tenantId, id, this.log),
    }, this.search);
    const run = await this.runLoop(buildSystemPrompt(start.config), start.history, tools);

    if (run.kind === 'failed') {
      // The model could not give a usable answer: do not leave the customer waiting.
      if (!state.handedOff) await this.handoff(tenantId, conversationId, run.reason);
      return { status: 'handed_off', reason: run.reason };
    }

    // 3. Save the reply, but only if nothing changed while we were thinking.
    const saved = await this.dbs.withTenant(tenantId, async (tx) => {
      const [conv] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .for('update'); // serialises with a human's reply and with new inbound messages
      if (!conv) return { dropped: 'mode_changed' as const };
      // A handoff made by this very run is expected; any other change of mode is not.
      if (conv.mode !== 'ai' && !state.handedOff) return { dropped: 'mode_changed' as const };
      const stale = await this.staleReason(tx, conversationId, triggerSeq);
      if (stale) return { dropped: stale };

      const now = new Date();
      const [message] = await tx
        .insert(messages)
        .values({
          tenantId,
          conversationId,
          channel: conv.channel,
          direction: 'out',
          sentBy: 'ai',
          status: 'pending',
          text: run.text,
          configVersion: start.config.version,
          usage: { ...run.usage, model: run.model, steps: run.steps, platformPromptVersion: PLATFORM_PROMPT_VERSION },
          createdAt: now,
        })
        .returning();
      const [updated] = await tx
        .update(conversations)
        .set({ lastMessageAt: now, lastMessageText: run.text })
        .where(eq(conversations.id, conversationId))
        .returning();
      const [contact] = await tx.select().from(contacts).where(eq(contacts.id, conv.contactId));
      return { message, conversation: toConversationDto(updated, contact) };
    });

    if (saved.dropped !== undefined) {
      this.log.log(`reply for ${conversationId} dropped: ${saved.dropped}`);
      return { status: 'dropped', reason: saved.dropped };
    }

    // 4. Hand the saved message to the channel sender, then tell the dashboards.
    try {
      await this.outbound.add('send', { tenantId, messageId: saved.message.id });
    } catch (err) {
      this.log.error(`could not queue AI reply: ${(err as Error).message}`);
      await this.dbs.withTenant(tenantId, (tx) =>
        tx.update(messages).set({ status: 'failed' }).where(eq(messages.id, saved.message.id)),
      );
    }
    await this.events.publish(tenantId, {
      name: 'message:new',
      data: { conversationId, message: toMessageDto(saved.message) },
    });
    await this.events.publish(tenantId, { name: 'conversation:updated', data: { conversation: saved.conversation } });
    return { status: 'replied', messageId: saved.message.id };
  }

  /** Called when every retry of the job failed (LLM down, bad credentials, ...). */
  async handleFailure(job: AiJob, error: Error): Promise<void> {
    this.log.error(`AI reply for ${job.conversationId} failed for good: ${error.message}`);
    await this.handoff(job.tenantId, job.conversationId, 'The AI assistant was unavailable').catch((e) =>
      this.log.error(`handoff after failure failed: ${(e as Error).message}`),
    );
  }

  /** Switch to human mode, remember why, tell the dashboards. Safe to call twice. */
  async handoff(tenantId: string, conversationId: string, reason: string): Promise<void> {
    const res = await this.dbs.withTenant(tenantId, async (tx) => {
      const handoffAt = new Date();
      const [updated] = await tx
        .update(conversations)
        .set({ mode: 'human', handoffReason: reason, handoffAt })
        .where(and(eq(conversations.id, conversationId), eq(conversations.mode, 'ai')))
        .returning();
      if (!updated) return null; // already human or paused: keep the original reason, tell nobody twice
      const [contact] = await tx.select().from(contacts).where(eq(contacts.id, updated.contactId));
      // Same transaction as the mode change: the owner is told about every real handoff.
      const note = await recordNotification(tx, tenantId, 'handoff', `${conversationId}:${handoffAt.toISOString()}`);
      return { conv: toConversationDto(updated, contact), notificationId: note.id };
    });
    if (!res) return;
    await dispatchNotification(this.notifyQueue, tenantId, res.notificationId, this.log);
    await this.events.publish(tenantId, { name: 'conversation:updated', data: { conversation: res.conv } });
  }

  /** null = the job is still the right one to answer. */
  private async staleReason(tx: Db, conversationId: string, triggerSeq: number) {
    const [latest] = await tx
      .select({ seq: sql<number>`max(${messages.seq})` })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.direction, 'in')));
    if (!latest || Number(latest.seq) !== triggerSeq) return 'superseded' as const;
    const [answered] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(eq(messages.conversationId, conversationId), eq(messages.direction, 'out'), gt(messages.seq, triggerSeq)),
      )
      .limit(1);
    return answered ? ('already_answered' as const) : null;
  }

  private async runLoop(
    system: string,
    history: LlmMessage[],
    tools: ToolExecutor,
  ): Promise<
    | { kind: 'text'; text: string; usage: LlmUsage; model: string; steps: number }
    | { kind: 'failed'; reason: string }
  > {
    const messagesSoFar = [...history];
    const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

    for (let step = 1; step <= this.opts.maxSteps; step++) {
      const res = await this.llm.complete({
        system,
        messages: messagesSoFar,
        tools: TOOL_DEFINITIONS,
        maxTokens: this.opts.maxTokens,
      });
      usage.inputTokens += res.usage.inputTokens;
      usage.outputTokens += res.usage.outputTokens;
      usage.cacheReadTokens += res.usage.cacheReadTokens;
      usage.cacheWriteTokens += res.usage.cacheWriteTokens;

      if (res.stopReason === 'tool_use') {
        const calls = res.content.filter((b) => b.type === 'tool_use');
        messagesSoFar.push({ role: 'assistant', content: res.content, raw: res.raw });
        const results = [];
        // Sequential on purpose: a handoff must be visible to the calls after it.
        for (const call of calls) {
          if (call.type !== 'tool_use') continue;
          const out = await tools.run(call.name, call.input);
          results.push({ type: 'tool_result' as const, toolUseId: call.id, content: out.content, isError: out.isError });
        }
        messagesSoFar.push({ role: 'user', content: results });
        continue;
      }

      if (res.stopReason === 'end_turn') {
        const text = res.content
          .filter((b) => b.type === 'text')
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('\n')
          .trim();
        if (!text) return { kind: 'failed', reason: 'The AI assistant produced an empty reply' };
        return { kind: 'text', text, usage, model: res.model, steps: step };
      }

      // refusal, max_tokens, anything else: its output is not safe to send as it is.
      return { kind: 'failed', reason: `The AI assistant could not answer (${res.stopReason})` };
    }
    return { kind: 'failed', reason: 'The AI assistant needed too many steps' };
  }
}

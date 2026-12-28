import type { LlmMessage } from '../llm/llm.client';

export interface HistoryRow {
  direction: string;
  text: string | null;
  transcript: string | null;
  attachments: unknown;
  status: string;
}

/**
 * Turn stored messages (oldest first) into LLM messages.
 * - customer messages are `user`, ours and the owner's are `assistant`
 * - messages that never went out (failed) are left out
 * - voice/image messages without text become a placeholder so the model can ask for text
 * - consecutive same-role messages are merged; the conversation must start with `user`
 */
export function toLlmHistory(rows: HistoryRow[]): LlmMessage[] {
  const out: LlmMessage[] = [];
  for (const m of rows) {
    if (m.status === 'failed') continue;
    const role = m.direction === 'in' ? 'user' : 'assistant';
    const atts = Array.isArray(m.attachments) ? (m.attachments as { type?: string }[]) : [];
    const hasFile = atts.some((a) => a?.type !== 'voice');
    const transcript = m.transcript?.trim();
    // Speech recognition can mishear names, numbers and Uzbek words: say so, the model should double-check them.
    const text =
      m.text?.trim() ||
      (transcript ? `[voice message, transcribed automatically] ${transcript}` : '') ||
      (hasFile ? '[the customer sent an image or file]' : '[the customer sent a voice message that is not transcribed]');
    const last = out.at(-1);
    if (last && last.role === role) last.content = `${last.content as string}\n${text}`;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role === 'assistant') out.shift();
  return out;
}

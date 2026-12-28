import {
  LlmBlock,
  LlmClient,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmStopReason,
} from './llm.client';

export interface GeminiClientOptions {
  model: string;
  apiKey: string;
  /** Override for tests or a proxy. */
  baseUrl?: string;
  /** Inject for tests. Defaults to the global fetch (Node 22). */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Subset of the generateContent REST types that we use. */
interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}
interface GeminiResponse {
  candidates?: { content?: GeminiContent; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  modelVersion?: string;
}

const DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Gemini via the public generateContent REST API (works with a free Google AI Studio key).
 * No SDK: one fetch call, so there is no extra dependency.
 */
export class GeminiLlmClient implements LlmClient {
  private readonly doFetch: typeof fetch;

  constructor(private readonly opts: GeminiClientOptions) {
    this.doFetch = opts.fetch ?? fetch;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const url = `${this.opts.baseUrl ?? DEFAULT_BASE}/models/${encodeURIComponent(
      this.opts.model,
    )}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: toGeminiContents(req.messages),
      ...(req.tools.length
        ? {
            tools: [
              {
                functionDeclarations: req.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parametersJsonSchema: t.inputSchema,
                })),
              },
            ],
          }
        : {}),
      generationConfig: { maxOutputTokens: req.maxTokens },
    };

    const res = await this.postWithRetry(url, body);
    const json = (await res.json()) as GeminiResponse;

    const candidate = json.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const content: LlmBlock[] = [];
    let n = 0;
    // Keep parts as returned (with thoughtSignature) so the next turn can echo them back.
    const rawParts: GeminiPart[] = [];
    for (const p of parts) {
      if (p.functionCall) {
        const id = p.functionCall.id ?? `call_${Date.now().toString(36)}_${n++}_${p.functionCall.name}`;
        content.push({
          type: 'tool_use',
          id,
          name: p.functionCall.name,
          input: p.functionCall.args ?? {},
        });
        rawParts.push(p);
      } else if (p.text !== undefined) {
        if (!p.thought) content.push({ type: 'text', text: p.text });
        rawParts.push(p);
      }
    }

    const hasToolUse = content.some((b) => b.type === 'tool_use');
    let stopReason: LlmStopReason = 'other';
    const fr = candidate?.finishReason;
    if (hasToolUse) stopReason = 'tool_use';
    else if (fr === 'STOP') stopReason = 'end_turn';
    else if (fr === 'MAX_TOKENS') stopReason = 'max_tokens';
    else if (fr === 'SAFETY' || fr === 'PROHIBITED_CONTENT' || json.promptFeedback?.blockReason)
      stopReason = 'refusal';

    const u = json.usageMetadata ?? {};
    return {
      content,
      stopReason,
      usage: {
        inputTokens: u.promptTokenCount ?? 0,
        // thinking tokens are billed as output
        outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        cacheReadTokens: u.cachedContentTokenCount ?? 0,
        cacheWriteTokens: 0,
      },
      model: json.modelVersion ?? this.opts.model,
      raw: { role: 'model', parts: rawParts },
    };
  }

  /** Retry 429/5xx a couple of times (free tier is rate limited). */
  private async postWithRetry(url: string, body: unknown): Promise<Response> {
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await this.doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.opts.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
      });
      if (res.ok) return res;
      lastErr = `Gemini API ${res.status}: ${(await res.text()).slice(0, 500)}`;
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
    throw new Error(lastErr);
  }
}

export function toGeminiContents(messages: LlmMessage[]): GeminiContent[] {
  // tool_use id -> function name, so a tool_result can name its function.
  const names = new Map<string, string>();
  for (const m of messages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content) if (b.type === 'tool_use') names.set(b.id, b.name);
  }

  const out: GeminiContent[] = [];
  for (const m of messages) {
    if (m.role === 'assistant' && m.raw && typeof m.raw === 'object' && 'parts' in m.raw) {
      out.push({ role: 'model', parts: (m.raw as { parts: GeminiPart[] }).parts });
      continue;
    }
    if (typeof m.content === 'string') {
      out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
      continue;
    }
    const parts: GeminiPart[] = m.content.map((b): GeminiPart => {
      if (b.type === 'text') return { text: b.text };
      if (b.type === 'tool_use') return { functionCall: { name: b.name, args: b.input as object } };
      return {
        functionResponse: {
          name: names.get(b.toolUseId) ?? 'unknown',
          response: b.isError ? { error: b.content } : { result: b.content },
        },
      };
    });
    out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
  }
  return out;
}

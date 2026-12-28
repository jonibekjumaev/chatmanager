import { describe, expect, it } from 'vitest';
import { GeminiLlmClient, toGeminiContents } from '../src/llm/gemini.client';
import { createLlmClient } from '../src/llm/llm.factory';
import { AnthropicLlmClient } from '../src/llm/anthropic.client';
import type { LlmRequest } from '../src/llm/llm.client';

function fakeFetch(responses: { status?: number; body: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const req: LlmRequest = {
  system: 'sys',
  maxTokens: 100,
  tools: [{ name: 'search_products', description: 'd', inputSchema: { type: 'object', properties: {} } }],
  messages: [{ role: 'user', content: 'tort narxi?' }],
};
const usage = { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 6 };

describe('GeminiLlmClient', () => {
  it('maps a tool call and sends tools, system and key', async () => {
    const { f, calls } = fakeFetch([
      {
        body: {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'search_products', args: { query: 'tort' } }, thoughtSignature: 'sig' }],
              },
            },
          ],
          usageMetadata: usage,
        },
      },
    ]);
    const c = new GeminiLlmClient({ model: 'gemini-2.5-flash', apiKey: 'K', fetch: f });
    const res = await c.complete(req);
    expect(res.stopReason).toBe('tool_use');
    expect(res.content[0]).toMatchObject({ type: 'tool_use', name: 'search_products', input: { query: 'tort' } });
    expect(res.usage.outputTokens).toBe(10);
    expect(calls[0].url).toContain('models/gemini-2.5-flash:generateContent');
    expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('K');
    const sent = JSON.parse(calls[0].init.body as string);
    expect(sent.systemInstruction.parts[0].text).toBe('sys');
    expect(sent.tools[0].functionDeclarations[0].name).toBe('search_products');
  });

  it('round-trips: tool result becomes functionResponse, raw parts keep thoughtSignature', async () => {
    const { f } = fakeFetch([
      {
        body: {
          candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'search_products', args: {} }, thoughtSignature: 'sig' }] } }],
        },
      },
    ]);
    const res = await new GeminiLlmClient({ model: 'm', apiKey: 'k', fetch: f }).complete(req);
    const id = (res.content[0] as { id: string }).id;
    const contents = toGeminiContents([
      ...req.messages,
      { role: 'assistant', content: res.content, raw: res.raw },
      { role: 'user', content: [{ type: 'tool_result', toolUseId: id, content: 'tort 50000' }] },
    ]);
    expect(contents[1].parts[0].thoughtSignature).toBe('sig');
    expect(contents[2]).toEqual({
      role: 'user',
      parts: [{ functionResponse: { name: 'search_products', response: { result: 'tort 50000' } } }],
    });
  });

  it('returns text, drops thought parts, maps MAX_TOKENS and safety', async () => {
    const { f } = fakeFetch([
      { body: { candidates: [{ finishReason: 'MAX_TOKENS', content: { role: 'model', parts: [{ text: 'hmm', thought: true }, { text: 'Salom' }] } }] } },
      { body: { promptFeedback: { blockReason: 'SAFETY' } } },
    ]);
    const c = new GeminiLlmClient({ model: 'm', apiKey: 'k', fetch: f });
    const a = await c.complete(req);
    expect(a.content).toEqual([{ type: 'text', text: 'Salom' }]);
    expect(a.stopReason).toBe('max_tokens');
    expect((await c.complete(req)).stopReason).toBe('refusal');
  });

  it('retries 429 then fails clearly on 400', async () => {
    const ok = { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'ok' }] } }] };
    const { f, calls } = fakeFetch([{ status: 429, body: {} }, { body: ok }]);
    const res = await new GeminiLlmClient({ model: 'm', apiKey: 'k', fetch: f }).complete(req);
    expect(res.stopReason).toBe('end_turn');
    expect(calls).toHaveLength(2);
    const bad = fakeFetch([{ status: 400, body: { error: 'bad key' } }]);
    await expect(new GeminiLlmClient({ model: 'm', apiKey: 'k', fetch: bad.f }).complete(req)).rejects.toThrow(/400/);
  });
});

describe('createLlmClient', () => {
  it('defaults to Anthropic', () => {
    expect(createLlmClient({ LLM_PROVIDER: 'anthropic', LLM_EFFORT: 'medium' })).toBeInstanceOf(AnthropicLlmClient);
  });
  it('builds Gemini and requires a key', () => {
    expect(createLlmClient({ LLM_PROVIDER: 'gemini', LLM_EFFORT: 'medium', GEMINI_API_KEY: 'k' })).toBeInstanceOf(GeminiLlmClient);
    expect(() => createLlmClient({ LLM_PROVIDER: 'gemini', LLM_EFFORT: 'medium' })).toThrow(/GEMINI_API_KEY/);
  });
});

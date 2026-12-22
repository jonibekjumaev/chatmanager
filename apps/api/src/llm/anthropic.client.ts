import Anthropic from '@anthropic-ai/sdk';
import {
  LlmBlock,
  LlmClient,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmStopReason,
} from './llm.client';

export interface AnthropicClientOptions {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Inject for tests. By default the SDK resolves credentials from the environment. */
  client?: Anthropic;
}

const STOP_REASONS: Record<string, LlmStopReason> = {
  end_turn: 'end_turn',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
};

export class AnthropicLlmClient implements LlmClient {
  private readonly client: Anthropic;

  constructor(private readonly opts: AnthropicClientOptions) {
    // The SDK retries 429/5xx/connection errors by itself (default 2 retries).
    this.client = opts.client ?? new Anthropic({ timeout: 60_000 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const response = await this.client.messages.create({
      model: this.opts.model,
      max_tokens: req.maxTokens,
      // The system prompt is identical for every turn of a shop (until its config
      // changes), so cache it. The cache covers tools + system (render order).
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      })),
      messages: req.messages.map(toAnthropicMessage),
      output_config: { effort: this.opts.effort },
    });

    const content: LlmBlock[] = [];
    for (const block of response.content) {
      if (block.type === 'text') content.push({ type: 'text', text: block.text });
      else if (block.type === 'tool_use')
        content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
      // thinking blocks stay only in `raw`
    }

    return {
      content,
      stopReason: STOP_REASONS[response.stop_reason ?? ''] ?? 'other',
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
      model: response.model,
      raw: response.content,
    };
  }
}

function toAnthropicMessage(m: LlmMessage): Anthropic.MessageParam {
  if (m.role === 'assistant' && m.raw) {
    return { role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] };
  }
  if (typeof m.content === 'string') return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: m.content.map((b): Anthropic.ContentBlockParam => {
      if (b.type === 'text') return { type: 'text', text: b.text };
      if (b.type === 'tool_use')
        return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
      return {
        type: 'tool_result',
        tool_use_id: b.toolUseId,
        content: b.content,
        is_error: b.isError,
      };
    }),
  };
}

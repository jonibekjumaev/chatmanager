/**
 * Provider-neutral LLM interface (architecture doc: "Provider behind an LlmClient
 * interface, so the model can be swapped"). The agent loop only knows these types.
 */
export type LlmBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string | LlmBlock[];
  /**
   * Provider-specific original content of an assistant turn (for Anthropic: includes
   * thinking blocks). Sent back unchanged so a tool loop keeps its reasoning valid.
   */
  raw?: unknown;
}

export interface LlmTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  maxTokens: number;
}

export type LlmStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface LlmResponse {
  content: LlmBlock[];
  stopReason: LlmStopReason;
  usage: LlmUsage;
  model: string;
  raw: unknown;
}

export interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export const LLM_CLIENT = Symbol('LLM_CLIENT');

import { EMBEDDING_DIMENSIONS } from '../../db/schema';

/** Provider-neutral, like LlmClient. `kind` matters for providers that embed queries and documents differently. */
export interface EmbeddingClient {
  readonly model: string;
  embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]>;
}
export const EMBEDDING_CLIENT = Symbol('EMBEDDING_CLIENT');

const BATCH = 64;

/**
 * Voyage AI (Anthropic's recommended embeddings provider). POST /v1/embeddings
 * with { input, model, input_type, output_dimension }.
 * Not yet run against the live API: there was no key in the build environment.
 */
export class VoyageEmbeddingClient implements EmbeddingClient {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      out.push(...(await this.call(texts.slice(i, i + BATCH), kind)));
    }
    return out;
  }

  private async call(input: string[], kind: 'document' | 'query'): Promise<number[][]> {
    const res = await this.fetchImpl('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ input, model: this.model, input_type: kind, output_dimension: EMBEDDING_DIMENSIONS }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { data?: { embedding: number[]; index?: number }[]; detail?: string };
    if (!res.ok || !body.data) {
      throw new Error(`Embeddings request failed (${res.status}): ${body.detail ?? 'unknown error'}`);
    }
    if (body.data.length !== input.length) throw new Error('Embeddings response has the wrong number of vectors');
    const vectors = [...body.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding);
    if (vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
      throw new Error(`Embeddings model returned vectors that are not ${EMBEDDING_DIMENSIONS}-dimensional`);
    }
    return vectors;
  }
}

import { describe, expect, it } from 'vitest';
import { GeminiEmbeddingClient } from '../src/catalog/embedding/embedding.client';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';

const vec = (x: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? x : 0));
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('GeminiEmbeddingClient', () => {
  it('sends 1024 dims, task types, key in a header; normalises vectors', async () => {
    const { f, calls } = fakeFetch(200, { embeddings: [{ values: vec(3) }, { values: vec(5) }] });
    const c = new GeminiEmbeddingClient('KEY', 'gemini-embedding-001', f);
    const out = await c.embed(['a', 'b'], 'document');
    expect(out[0][0]).toBeCloseTo(1);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
    expect(calls[0].url).not.toContain('KEY');
    expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('KEY');
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.requests).toHaveLength(2);
    expect(body.requests[0]).toMatchObject({ model: 'models/gemini-embedding-001', taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 1024 });
  });

  it('uses RETRIEVAL_QUERY for queries', async () => {
    const { f, calls } = fakeFetch(200, { embeddings: [{ values: vec(1) }] });
    await new GeminiEmbeddingClient('K', 'm', f).embed(['q'], 'query');
    expect(JSON.parse(calls[0].init.body as string).requests[0].taskType).toBe('RETRIEVAL_QUERY');
  });

  it('splits more than 100 texts into batches', async () => {
    const { f, calls } = fakeFetch(200, { embeddings: [] });
    const c = new GeminiEmbeddingClient('K', 'm', async (u, i) => {
      const n = JSON.parse(i!.body as string).requests.length;
      calls.push({ url: String(u), init: i! });
      return new Response(JSON.stringify({ embeddings: Array.from({ length: n }, () => ({ values: vec(1) })) }));
    });
    void f;
    expect(await c.embed(Array.from({ length: 150 }, (_, i) => `t${i}`), 'document')).toHaveLength(150);
    expect(calls).toHaveLength(2);
  });

  it('throws a readable error and on wrong dimensions', async () => {
    await expect(new GeminiEmbeddingClient('K', 'm', fakeFetch(400, { error: { message: 'API key not valid' } }).f).embed(['a'], 'query')).rejects.toThrow(/400.*API key not valid/);
    await expect(new GeminiEmbeddingClient('K', 'm', fakeFetch(200, { embeddings: [{ values: [1, 2] }] }).f).embed(['a'], 'query')).rejects.toThrow(/1024/);
  });
});

import { SttClient, SttError } from './stt.client';

export interface OpenAiSttOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  language?: string;
  fetchImpl?: typeof fetch;
}

/** Talks to an OpenAI-compatible `POST {baseUrl}/audio/transcriptions` endpoint. */
export class OpenAiCompatibleStt implements SttClient {
  constructor(private readonly o: OpenAiSttOptions) {}

  async transcribe(input: { audio: Buffer; filename: string; mimeType: string }): Promise<string> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(input.audio)], { type: input.mimeType }), input.filename);
    form.set('model', this.o.model);
    form.set('response_format', 'json');
    if (this.o.language) form.set('language', this.o.language);

    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`${this.o.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, {
        method: 'POST',
        headers: this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {},
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new SttError(`STT request failed: ${(e as Error).message}`, false); // network / timeout: retry
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 200);
      // 4xx (except 408/429) will not get better by itself; 5xx and rate limits will.
      const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      throw new SttError(`STT failed (${res.status}): ${body}`, permanent);
    }
    const json = (await res.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof json?.text !== 'string') throw new SttError('STT returned no text', false);
    return json.text;
  }
}

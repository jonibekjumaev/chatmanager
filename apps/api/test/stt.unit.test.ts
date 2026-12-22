import { describe, expect, it, vi } from 'vitest';
import { OpenAiCompatibleStt } from '../src/stt/openai-stt.client';
import { SttError } from '../src/stt/stt.client';
import { telegramDownloader } from '../src/stt/telegram-file';
import { TelegramApiError } from '../src/channels/telegram-api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const audio = { audio: Buffer.from('OggS...'), filename: 'voice.ogg', mimeType: 'audio/ogg' };

describe('OpenAiCompatibleStt', () => {
  const make = (f: typeof fetch, language?: string) =>
    new OpenAiCompatibleStt({ baseUrl: 'https://stt.example/v1/', model: 'whisper-x', apiKey: 'KEY', language, fetchImpl: f });

  it('posts multipart audio with model, key and optional language; returns the text', async () => {
    const f = vi.fn(async () => json(200, { text: 'Salom, tort bormi?' }));
    expect(await make(f as never, 'uz').transcribe(audio)).toBe('Salom, tort bormi?');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://stt.example/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer KEY');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-x');
    expect(form.get('language')).toBe('uz');
    expect((form.get('file') as File).name).toBe('voice.ogg');
  });

  it('omits language when not configured (the model detects uz/ru by itself)', async () => {
    const f = vi.fn(async () => json(200, { text: 'x' }));
    await make(f as never).transcribe(audio);
    expect(((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData).has('language')).toBe(false);
  });

  it.each([
    [400, true],
    [401, true],
    [413, true],
    [429, false],
    [500, false],
    [503, false],
  ])('HTTP %i is %s-permanent', async (status, permanent) => {
    const e = await make((async () => json(status, { error: 'x' })) as never).transcribe(audio).catch((x: SttError) => x);
    expect(e).toBeInstanceOf(SttError);
    expect((e as SttError).permanent).toBe(permanent);
  });

  it('a network error or a malformed answer is retryable, and the key never appears in errors', async () => {
    const net = await make((async () => { throw new TypeError('fetch failed'); }) as never).transcribe(audio).catch((x: SttError) => x);
    expect(net).toMatchObject({ permanent: false });
    const bad = await make((async () => json(200, { nope: 1 })) as never).transcribe(audio).catch((x: SttError) => x);
    expect(bad).toMatchObject({ permanent: false });
    expect(String((net as Error).message) + String((bad as Error).message)).not.toContain('KEY');
  });
});

describe('telegramDownloader', () => {
  const TOKEN = '123:SECRET';
  const route = (opts: { file?: unknown; fileStatus?: number; bytes?: Buffer; ok?: boolean }) =>
    vi.fn(async (url: string) => {
      if (url.endsWith('/getFile')) return json(opts.fileStatus ?? 200, opts.fileStatus && opts.fileStatus >= 400 ? { ok: false, description: 'bad' } : { ok: true, result: opts.file ?? { file_path: 'voice/file_1.oga', file_size: 5 } });
      return opts.ok === false ? new Response('no', { status: 404 }) : new Response(new Uint8Array(opts.bytes ?? Buffer.from('12345')));
    });

  it('gets the file path, downloads it and names it by extension', async () => {
    const f = route({});
    const file = await telegramDownloader(TOKEN, f as never)('FID', 1000);
    expect(file).toMatchObject({ filename: 'voice.oga', mimeType: 'audio/ogg' });
    expect(file.data.toString()).toBe('12345');
    expect(f.mock.calls.map((c) => c[0])).toEqual([`https://api.telegram.org/bot${TOKEN}/getFile`, `https://api.telegram.org/file/bot${TOKEN}/voice/file_1.oga`]);
  });

  it('refuses a too-large file before downloading it (declared size)', async () => {
    const f = route({ file: { file_path: 'a.oga', file_size: 5000 } });
    await expect(telegramDownloader(TOKEN, f as never)('F', 1000)).rejects.toMatchObject({ permanent: true });
    expect(f).toHaveBeenCalledTimes(1); // getFile only
  });

  it('also enforces the limit on what was really received (size may be missing)', async () => {
    const f = route({ file: { file_path: 'a.oga' }, bytes: Buffer.alloc(2000) });
    await expect(telegramDownloader(TOKEN, f as never)('F', 1000)).rejects.toMatchObject({ permanent: true });
  });

  it('empty audio and a missing path are permanent', async () => {
    await expect(telegramDownloader(TOKEN, route({ bytes: Buffer.alloc(0) }) as never)('F', 10)).rejects.toMatchObject({ permanent: true });
    await expect(telegramDownloader(TOKEN, route({ file: {} }) as never)('F', 10)).rejects.toMatchObject({ permanent: true });
  });

  it('Telegram errors keep their permanence; the token never appears in messages', async () => {
    const gone = await telegramDownloader(TOKEN, route({ fileStatus: 400 }) as never)('F', 10).catch((e) => e);
    expect(gone).toBeInstanceOf(TelegramApiError);
    expect(gone.permanent).toBe(true);
    const dl = await telegramDownloader(TOKEN, route({ ok: false }) as never)('F', 10).catch((e) => e);
    expect(dl).toBeInstanceOf(TelegramApiError);
    expect(dl.message).not.toContain('SECRET');
  });
});

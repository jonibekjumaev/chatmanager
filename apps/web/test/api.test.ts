import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '@/lib/api';

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const make = (fetchImpl: typeof fetch, token: string | null = 'T', onUnauthorized = vi.fn()) => ({
  api: createApiClient({ baseUrl: 'http://api', getToken: () => token, onUnauthorized, fetchImpl }),
  onUnauthorized,
});

describe('api client', () => {
  it('sends the bearer token and a JSON body', async () => {
    const f = vi.fn(async () => res(200, { ok: 1 }));
    await make(f as never).api.post('/x', { a: 1 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/x');
    expect(init.headers).toMatchObject({ authorization: 'Bearer T', 'content-type': 'application/json' });
    expect(init.body).toBe('{"a":1}');
  });

  it('does not send an authorization header without a token', async () => {
    const f = vi.fn(async () => res(200, {}));
    await make(f as never, null).api.get('/x');
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers).not.toHaveProperty('authorization');
  });

  it('turns API errors into ApiError with the server message (arrays joined)', async () => {
    const e1 = await make((async () => res(400, { message: 'Validation failed' })) as never).api.get('/x').catch((e: ApiError) => e) as ApiError;
    expect(e1).toBeInstanceOf(ApiError);
    expect(e1).toMatchObject({ status: 400, message: 'Validation failed' });
    const e2 = await make((async () => res(400, { message: ['a', 'b'] })) as never).api.get('/x').catch((e: ApiError) => e) as ApiError;
    expect(e2.message).toBe('a, b');
    const e3 = await make((async () => new Response('<html>', { status: 502 })) as never).api.get('/x').catch((e: ApiError) => e) as ApiError;
    expect(e3.message).toBe('Xatolik (502)');
  });

  it('reports a network failure in plain language', async () => {
    const e = await make((async () => { throw new TypeError('fetch failed'); }) as never).api.get('/x').catch((x: ApiError) => x) as ApiError;
    expect(e).toMatchObject({ status: 0 });
    expect(e.message).toMatch(/ulanib bo/);
  });

  it('a 401 for a request with a token ends the session; a failed login does not', async () => {
    const a = make((async () => res(401, { message: 'Unauthorized' })) as never, 'T');
    await a.api.get('/conversations').catch(() => undefined);
    expect(a.onUnauthorized).toHaveBeenCalledTimes(1);
    const b = make((async () => res(401, { message: 'Invalid credentials' })) as never, null);
    await b.api.post('/auth/login', {}).catch(() => undefined);
    expect(b.onUnauthorized).not.toHaveBeenCalled();
  });

  it('uploads a file as multipart without forcing a JSON content type', async () => {
    const f = vi.fn(async () => res(200, { id: 'i1' }));
    const form = new FormData();
    form.append('file', new File(['a,b'], 'x.csv', { type: 'text/csv' }));
    await make(f as never).api.upload('/products/import', form);
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.headers).not.toHaveProperty('content-type'); // the browser adds the multipart boundary
    expect(init.headers).toMatchObject({ authorization: 'Bearer T' });
  });

  it('handles 204 No Content (delete)', async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await expect(make(f as never).api.delete('/products/1')).resolves.toBeNull();
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE');
  });
});

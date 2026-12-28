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

describe('api client: refresh and idempotency', () => {
  const setup = (responses: Response[] | ((token: string) => Response), refreshImpl?: () => Promise<boolean>) => {
    let token = 'OLD';
    const seen: string[] = [];
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).authorization ?? '';
      seen.push(auth);
      return typeof responses === 'function' ? responses(auth) : responses.shift()!;
    });
    const onUnauthorized = vi.fn();
    const refreshSession = vi.fn(refreshImpl ?? (async () => ((token = 'NEW'), true)));
    const api = createApiClient({ baseUrl: 'http://api', getToken: () => token, onUnauthorized, refreshSession, fetchImpl: f as never });
    return { api, f, seen, onUnauthorized, refreshSession };
  };
  const byToken = (auth: string) => (auth === 'Bearer NEW' ? res(200, { ok: 1 }) : res(401, { message: 'Unauthorized' }));

  it('renews an expired token and repeats the request once, without logging out', async () => {
    const { api, seen, onUnauthorized, refreshSession } = setup(byToken);
    expect(await api.get('/x')).toEqual({ ok: 1 });
    expect(seen).toEqual(['Bearer OLD', 'Bearer NEW']);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('parallel failing requests share ONE refresh (the refresh token is single-use)', async () => {
    const { api, refreshSession } = setup(byToken);
    const r = await Promise.all([api.get('/a'), api.get('/b'), api.get('/c'), api.post('/d', {})]);
    expect(r).toHaveLength(4);
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('ends the session when the refresh is refused', async () => {
    const { api, onUnauthorized } = setup(() => res(401, { message: 'x' }), async () => false);
    await expect(api.get('/x')).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not loop: a 401 right after a successful refresh ends the session', async () => {
    const { api, f, onUnauthorized, refreshSession } = setup(() => res(401, { message: 'x' }));
    await expect(api.get('/x')).rejects.toMatchObject({ status: 401 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when the refresh fails on the network', async () => {
    const { api, onUnauthorized } = setup(() => res(401, { message: 'x' }), async () => {
      throw new Error('offline');
    });
    await expect(api.get('/x')).rejects.toMatchObject({ status: 0 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('a wrong password on login (no token) is never refreshed', async () => {
    const f = vi.fn(async () => res(401, { message: 'Invalid credentials' }));
    const refreshSession = vi.fn(async () => true);
    const api = createApiClient({ baseUrl: 'http://api', getToken: () => null, onUnauthorized: vi.fn(), refreshSession, fetchImpl: f as never });
    await expect(api.post('/auth/login', {})).rejects.toMatchObject({ status: 401 });
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('sends extra headers such as Idempotency-Key', async () => {
    const { api, f } = setup(() => res(200, {}));
    await api.post('/x', { a: 1 }, { 'Idempotency-Key': 'k-12345678' });
    expect((f.mock.calls[0]![1].headers as Record<string, string>)['Idempotency-Key']).toBe('k-12345678');
  });
});

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ApiClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string): Promise<T>;
  /** multipart/form-data (file uploads). The browser sets the content type and boundary. */
  upload<T>(path: string, form: FormData): Promise<T>;
  /**
   * Trade the refresh token for a new access token. Resolves true when the session continues,
   * false when the server refused (log in again). Rejects on a network error. Concurrent calls share one request.
   */
  refresh?(): Promise<boolean>;
}

interface Options {
  baseUrl: string;
  getToken: () => string | null;
  /** Called on 401 for a request that carried a token: the session is over. */
  onUnauthorized: () => void;
  /** Does the actual refresh (see ApiClient.refresh). Without it a 401 ends the session at once. */
  refreshSession?: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

/** NestJS errors look like {message: string | string[]}; show something readable. */
function messageOf(body: unknown, status: number): string {
  const m = (body as { message?: unknown } | null)?.message;
  if (typeof m === 'string') return m;
  if (Array.isArray(m)) return m.join(', ');
  return `Xatolik (${status})`;
}

export function createApiClient(o: Options): ApiClient {
  // One refresh at a time: ten requests failing together must not spend the (single-use) refresh token ten times.
  let inflight: Promise<boolean> | null = null;
  function refresh(): Promise<boolean> {
    if (!o.refreshSession) return Promise.resolve(false);
    inflight ??= o.refreshSession().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>, retried = false): Promise<T> {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const token = o.getToken();
    let res: Response;
    try {
      res = await (o.fetchImpl ?? fetch)(`${o.baseUrl}${path}`, {
        method,
        headers: {
          ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, "Serverga ulanib bo'lmadi. Internetni tekshiring.");
    }
    // 204 No Content (delete) has no body.
    const json: unknown = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      // Only a rejected *token* ends the session; a wrong password on /auth/login is just an error.
      if (res.status === 401 && token) {
        // An expired access token is normal (they are short-lived): get a new one and repeat once.
        if (!retried) {
          let renewed = false;
          // Another request may already have renewed it while this one was in flight.
          if (o.getToken() !== token) renewed = true;
          else {
            try {
              renewed = await refresh();
            } catch {
              throw new ApiError(0, "Serverga ulanib bo'lmadi. Internetni tekshiring.");
            }
          }
          if (renewed) return call<T>(method, path, body, headers, true);
        }
        o.onUnauthorized();
      }
      throw new ApiError(res.status, messageOf(json, res.status));
    }
    return json as T;
  }
  return {
    get: (p) => call('GET', p),
    post: (p, b, h) => call('POST', p, b, h),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    delete: (p) => call('DELETE', p),
    upload: (p, f) => call('POST', p, f),
    refresh,
  };
}

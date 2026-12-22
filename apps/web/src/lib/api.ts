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
  post<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string): Promise<T>;
  /** multipart/form-data (file uploads). The browser sets the content type and boundary. */
  upload<T>(path: string, form: FormData): Promise<T>;
}

interface Options {
  baseUrl: string;
  getToken: () => string | null;
  /** Called on 401 for a request that carried a token: the session is over. */
  onUnauthorized: () => void;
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
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const token = o.getToken();
    let res: Response;
    try {
      res = await (o.fetchImpl ?? fetch)(`${o.baseUrl}${path}`, {
        method,
        headers: {
          ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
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
      if (res.status === 401 && token) o.onUnauthorized();
      throw new ApiError(res.status, messageOf(json, res.status));
    }
    return json as T;
  }
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    delete: (p) => call('DELETE', p),
    upload: (p, f) => call('POST', p, f),
  };
}

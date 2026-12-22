/** Thin Telegram Bot API caller shared by the customer sender and the owner notifier. */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfterSeconds?: number,
  ) {
    // Never include the URL: it contains the bot token.
    super(`Telegram ${method} failed (${status}): ${description}`);
  }

  /** Bad request / blocked / not found will not get better by retrying. */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429 && this.status !== 408;
  }
}

export async function callTelegram<T>(
  token: string,
  method: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    description?: string;
    result?: T;
    parameters?: { retry_after?: number };
  };
  if (!res.ok || !json.ok || json.result === undefined) {
    throw new TelegramApiError(method, res.status, json.description ?? 'unknown', json.parameters?.retry_after);
  }
  return json.result;
}

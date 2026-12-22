import { ChannelSender, OutboundTarget, PermanentSendError } from './channel-sender';

export const IG_WINDOW_MS = 24 * 60 * 60 * 1000;
export const IG_HUMAN_AGENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export class InstagramApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | undefined,
    description: string,
  ) {
    // Never include the URL or token.
    super(`Instagram send failed (${status}${code ? `, code ${code}` : ''}): ${description}`);
  }
  /** 4xx other than rate limits / timeouts will not get better by retrying. */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429 && this.status !== 408;
  }
}

/**
 * Replies on Instagram. Meta only lets a business answer within 24 hours of the customer's last
 * message (messaging_type RESPONSE). A real person may still answer for up to 7 days with the
 * HUMAN_AGENT tag (needs the "Human Agent" feature approved for the app). The AI never uses it.
 */
export class InstagramSender implements ChannelSender {
  constructor(
    private readonly graphBase: string,
    /** Decrypted access token of this account, or null when the shop has none. */
    private readonly getToken: (tenantId: string, accountId: string) => Promise<string | null>,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** Which kind of send is allowed right now. Throws PermanentSendError when none is. */
  static mode(t: Pick<OutboundTarget, 'sentBy' | 'lastInboundAt'>, now: number): 'RESPONSE' | 'HUMAN_AGENT' {
    if (!t.lastInboundAt) throw new PermanentSendError('Mijoz hali yozmagan: Instagram birinchi bo‘lib yozishga ruxsat bermaydi.');
    const age = now - t.lastInboundAt.getTime();
    if (age <= IG_WINDOW_MS) return 'RESPONSE';
    if (t.sentBy === 'agent' && age <= IG_HUMAN_AGENT_WINDOW_MS) return 'HUMAN_AGENT';
    throw new PermanentSendError(
      t.sentBy === 'agent'
        ? 'Instagram oynasi yopilgan: mijoz 7 kundan beri yozmagan.'
        : 'Instagram 24 soatlik oynasi yopilgan: AI javob yubora olmaydi. Mijoz yana yozsa ochiladi.',
    );
  }

  async send(t: OutboundTarget): Promise<{ externalMessageId: string }> {
    const mode = InstagramSender.mode(t, this.now());
    const token = await this.getToken(t.tenantId, t.connectionId);
    if (!token) throw new PermanentSendError('Instagram akkaunti ulanmagan (token yo‘q).');

    const body: Record<string, unknown> = {
      recipient: { id: t.externalChatId },
      message: { text: t.text },
      messaging_type: mode === 'RESPONSE' ? 'RESPONSE' : 'MESSAGE_TAG',
      ...(mode === 'HUMAN_AGENT' ? { tag: 'HUMAN_AGENT' } : {}),
    };
    const res = await this.fetchImpl(`${this.graphBase.replace(/\/+$/, '')}/${encodeURIComponent(t.connectionId)}/messages`, {
      method: 'POST',
      // The token goes in a header, not the URL, so it cannot end up in logs.
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { message?: string; code?: number };
    };
    if (!res.ok || !json.message_id) {
      const code = json.error?.code;
      // Expired/revoked token (190) and "outside the allowed window" (10, 2534022 etc.) need a person, not a retry.
      const permanent = code === 190 || code === 10 || (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408);
      const err = new InstagramApiError(res.status, code, (json.error?.message ?? 'unknown').slice(0, 200));
      if (permanent) throw new PermanentSendError(err.message);
      throw err;
    }
    return { externalMessageId: json.message_id };
  }
}

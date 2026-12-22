import { ChannelSender, OutboundTarget } from './channel-sender';

/** Sends a reply on behalf of the shop through a Telegram business connection. */
export class TelegramSender implements ChannelSender {
  constructor(
    private readonly botToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(t: OutboundTarget): Promise<{ externalMessageId: string }> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        business_connection_id: t.connectionId,
        chat_id: Number(t.externalChatId),
        text: t.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!res.ok || !body.ok || body.result?.message_id === undefined) {
      // Never include the URL: it contains the bot token.
      throw new Error(`Telegram sendMessage failed (${res.status}): ${body.description ?? 'unknown'}`);
    }
    return { externalMessageId: String(body.result.message_id) };
  }
}

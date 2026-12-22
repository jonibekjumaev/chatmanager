import { callTelegram } from '../telegram-api';
import { ChannelSender, OutboundTarget } from './channel-sender';

/** Sends a reply on behalf of the shop through a Telegram business connection. */
export class TelegramSender implements ChannelSender {
  constructor(
    private readonly botToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(t: OutboundTarget): Promise<{ externalMessageId: string }> {
    const result = await callTelegram<{ message_id?: number }>(
      this.botToken,
      'sendMessage',
      { business_connection_id: t.connectionId, chat_id: Number(t.externalChatId), text: t.text },
      this.fetchImpl,
    );
    if (result.message_id === undefined) throw new Error('Telegram sendMessage returned no message id');
    return { externalMessageId: String(result.message_id) };
  }
}

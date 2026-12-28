import { Logger } from '@nestjs/common';
import { callTelegram } from '../channels/telegram-api';

export interface OwnerTarget {
  tenantId: string;
  telegramChatId: string | null;
  phone: string | null;
}

/** The strategy cannot deliver for a reason that retrying will not fix (not configured, stub). */
export class StrategyUnavailableError extends Error {}

/** One way of reaching the owner. The notifier picks one by `tenants.notify_channel`. */
export interface NotifyStrategy {
  readonly channel: 'telegram' | 'call';
  /** `text` is Telegram HTML; strategies that are not text convert it themselves. */
  send(target: OwnerTarget, text: string): Promise<void>;
}

/** Plain bot message to the owner's own chat. No business connection involved. */
export class TelegramOwnerStrategy implements NotifyStrategy {
  readonly channel = 'telegram' as const;
  constructor(
    private readonly botToken: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(target: OwnerTarget, text: string): Promise<void> {
    if (!this.botToken) throw new StrategyUnavailableError('TELEGRAM_BOT_TOKEN is not set');
    if (!target.telegramChatId) {
      throw new StrategyUnavailableError('The owner has not connected Telegram yet');
    }
    await callTelegram(
      this.botToken,
      'sendMessage',
      {
        chat_id: Number(target.telegramChatId),
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      },
      this.fetchImpl,
    );
  }
}

/**
 * MVP stub for the optional phone call. It only logs. It reports itself unavailable so the
 * notifier falls back to Telegram: choosing "call" must never mean "no notification at all".
 * A real provider (Twilio, Eskiz, a SIP gateway...) goes here later without touching the notifier.
 */
export class CallStubStrategy implements NotifyStrategy {
  readonly channel = 'call' as const;
  private readonly log = new Logger('CallStubStrategy');

  async send(target: OwnerTarget): Promise<void> {
    this.log.warn(`[stub] would call owner of tenant ${target.tenantId}; phone calls are not implemented yet`);
    throw new StrategyUnavailableError('Phone calls are not implemented yet');
  }
}

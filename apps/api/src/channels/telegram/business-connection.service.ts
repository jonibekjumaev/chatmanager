import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { callTelegram } from '../telegram-api';
import { loadEnv } from '../../config/env';
import { DbService } from '../../db/db.service';

interface BusinessConnectionUpdate {
  business_connection?: {
    id?: string;
    user_chat_id?: number;
    is_enabled?: boolean;
    /** Older Bot API versions. */
    can_reply?: boolean;
    rights?: { can_reply?: boolean };
  };
}

const MESSAGES: Record<string, (shop: string | null) => string> = {
  connected: (s) => `Telegram Business ulandi ✅ (${s}). Endi mijozlaringiz yozsa, AI javob beradi.`,
  disabled: (s) => `Telegram Business ulanishi o‘chirildi (${s}). Mijoz xabarlari endi qabul qilinmaydi.`,
  no_shop: () =>
    'Bu Telegram akkaunt hech qaysi do‘konga ulanmagan. Avval boshqaruv panelida “Telegram’ni ulash” qadamini bajaring, keyin Business ulanishini qaytadan qiling.',
  ambiguous: () => 'Bu Telegram akkaunt bir nechta do‘konga ulangan, qaysi biriga ulashni aniqlab bo‘lmadi. Qo‘llab-quvvatlashga yozing.',
  taken: () => 'Bu ulanish boshqa do‘konga tegishli.',
};

/**
 * "Settings > Business > Chatbots" in the owner's Telegram makes Telegram send us a
 * `business_connection` update. Tie it to the shop whose owner chat it came from.
 */
@Injectable()
export class BusinessConnectionService {
  private readonly log = new Logger(BusinessConnectionService.name);

  constructor(private readonly dbs: DbService) {}

  /** Replaceable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  /** True when the update was a business_connection (handled or not). */
  async tryHandle(update: unknown): Promise<boolean> {
    const c = (update as BusinessConnectionUpdate)?.business_connection;
    if (!c) return false;
    if (!c.id || typeof c.user_chat_id !== 'number') return true;
    // Connected, but the owner switched off replying: nothing useful can be sent through it.
    const canReply = c.rights?.can_reply ?? c.can_reply ?? true;
    const enabled = c.is_enabled !== false && canReply;
    const r = await this.dbs.db.execute<{ tenant_name: string | null; result: string }>(
      sql`select * from connect_business(${String(c.user_chat_id)}, ${c.id}, ${enabled})`,
    );
    const row = r.rows[0];
    this.log.log(`business_connection ${c.id}: ${row?.result}`);
    const text = row && MESSAGES[row.result]?.(row.tenant_name);
    const token = loadEnv().TELEGRAM_BOT_TOKEN;
    if (text && token) {
      try {
        await callTelegram(token, 'sendMessage', { chat_id: c.user_chat_id, text }, this.fetchImpl);
      } catch (e) {
        this.log.warn(`could not confirm business connection: ${(e as Error).message}`);
      }
    }
    return true;
  }
}

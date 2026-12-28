import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import IORedis from 'ioredis';
import { eq } from 'drizzle-orm';
import { callTelegram } from '../channels/telegram-api';
import { loadEnv } from '../config/env';
import { DbService } from '../db/db.service';
import { tenants } from '../db/schema';
import { REDIS } from '../queue/queue.module';
import { linkedMessage } from './messages';

const KEY = (token: string) => `cm:owner-link:${token}`;
const TTL_SECONDS = 15 * 60;

/**
 * Connects the owner's own Telegram chat to the shop without anyone typing a chat id.
 *
 *   dashboard -> POST /notify-settings/telegram-link -> https://t.me/<bot>?start=<token>
 *   owner taps it, Telegram sends "/start <token>" to our bot -> we store that chat's id.
 *
 * The token is random, single-use, expires in 15 minutes and maps to a tenant only in Redis,
 * so a chat id can never be attached to the wrong shop.
 */
@Injectable()
export class OwnerLinkService {
  private readonly log = new Logger(OwnerLinkService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  /** Replaceable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  async issue(tenantId: string): Promise<{ url: string; expiresInSeconds: number } | null> {
    const { TELEGRAM_BOT_USERNAME } = loadEnv();
    if (!TELEGRAM_BOT_USERNAME) return null;
    const token = randomBytes(24).toString('base64url'); // 32 chars: within Telegram's 64-char limit
    await this.redis.set(KEY(token), tenantId, 'EX', TTL_SECONDS);
    return { url: `https://t.me/${TELEGRAM_BOT_USERNAME}?start=${token}`, expiresInSeconds: TTL_SECONDS };
  }

  /**
   * Handle an inbound Telegram update if it is "/start <token>" from a private chat.
   * Returns true when the update was ours (so the ingest path ignores it).
   */
  async tryHandle(update: unknown): Promise<boolean> {
    const m = (update as { message?: { text?: string; chat?: { id?: number; type?: string } } })?.message;
    const match = m?.text?.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{16,64})$/);
    if (!m || !match || m.chat?.type !== 'private' || typeof m.chat.id !== 'number') return false;

    const tenantId = await this.redis.getdel(KEY(match[1]));
    if (!tenantId) {
      await this.reply(m.chat.id, 'Havola eskirgan yoki ishlatilgan. Boshqaruv panelidan yangisini oling.');
      return true;
    }
    const shop = await this.dbs.withTenant(tenantId, async (tx) => {
      const [t] = await tx
        .update(tenants)
        .set({ ownerTelegramChatId: String(m.chat!.id) })
        .where(eq(tenants.id, tenantId))
        .returning({ name: tenants.name });
      return t?.name ?? null;
    });
    if (shop) await this.reply(m.chat.id, linkedMessage(shop));
    return true;
  }

  private async reply(chatId: number, text: string) {
    const token = loadEnv().TELEGRAM_BOT_TOKEN;
    if (!token) return;
    try {
      await callTelegram(token, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML' }, this.fetchImpl);
    } catch (e) {
      // The link itself already worked; a missing confirmation is not worth failing the job.
      this.log.warn(`could not confirm owner link: ${(e as Error).message}`);
    }
  }
}

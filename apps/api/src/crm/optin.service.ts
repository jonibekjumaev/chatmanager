import { Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import IORedis from 'ioredis';
import { and, eq, sql } from 'drizzle-orm';
import { callTelegram } from '../channels/telegram-api';
import { loadEnv } from '../config/env';
import { DbService } from '../db/db.service';
import { contacts, tenants } from '../db/schema';
import { REDIS } from '../queue/queue.module';

const KEY = (token: string) => `cm:optin:${token}`;
const TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * A customer who writes to the shop in a Telegram business chat has never started a chat with the
 * bot, and a bot cannot message someone who has not. So marketing needs the customer's consent:
 *
 *   dashboard -> POST /crm/customers/:id/optin-link -> https://t.me/<bot>?start=c_<token>
 *   the owner sends the link in the business chat; the customer taps it, Telegram delivers
 *   "/start c_<token>" to our bot -> we store that private chat id and the opt-in.
 *   "/stop" in the bot chat withdraws it, for every shop that chat was subscribed to.
 */
@Injectable()
export class CustomerOptInService {
  private readonly log = new Logger(CustomerOptInService.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  /** Replaceable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  async issue(tenantId: string, contactId: string): Promise<{ url: string; expiresInSeconds: number }> {
    const { TELEGRAM_BOT_USERNAME } = loadEnv();
    if (!TELEGRAM_BOT_USERNAME) throw new UnprocessableEntityException('TELEGRAM_BOT_USERNAME is not set on the server');
    const [c] = await this.dbs.withTenant(tenantId, (tx) =>
      tx.select({ id: contacts.id, channel: contacts.channel }).from(contacts).where(eq(contacts.id, contactId)),
    );
    if (!c) throw new NotFoundException('Customer not found');
    if (c.channel !== 'telegram') throw new UnprocessableEntityException('Campaigns only reach Telegram customers');
    const token = randomBytes(18).toString('base64url'); // 24 chars; with "c_" well inside Telegram's 64
    await this.redis.set(KEY(token), JSON.stringify({ tenantId, contactId }), 'EX', TTL_SECONDS);
    return { url: `https://t.me/${TELEGRAM_BOT_USERNAME}?start=c_${token}`, expiresInSeconds: TTL_SECONDS };
  }

  /** Handle "/start c_<token>" and "/stop" from a private chat. True = the update was ours. */
  async tryHandle(update: unknown): Promise<boolean> {
    const m = (update as { message?: { text?: string; chat?: { id?: number; type?: string } } })?.message;
    if (!m?.text || m.chat?.type !== 'private' || typeof m.chat.id !== 'number') return false;
    const chatId = m.chat.id;

    if (/^\/stop(?:@\w+)?$/i.test(m.text.trim())) {
      const res = await this.dbs.db.execute<{ n: number }>(sql`select opt_out_by_bot_chat(${String(chatId)}) as n`);
      await this.reply(chatId, (res.rows[0]?.n ?? 0) > 0 ? 'Obuna bekor qilindi. Endi xabar yubormaymiz.' : 'Siz hech qaysi do‘kon xabarlariga obuna emassiz.');
      return true;
    }

    const match = m.text.match(/^\/start(?:@\w+)?\s+c_([A-Za-z0-9_-]{16,64})$/);
    if (!match) return false;
    const raw = await this.redis.getdel(KEY(match[1]));
    if (!raw) {
      await this.reply(chatId, 'Havola eskirgan yoki allaqachon ishlatilgan. Do‘kondan yangisini so‘rang.');
      return true;
    }
    const { tenantId, contactId } = JSON.parse(raw) as { tenantId: string; contactId: string };
    const shop = await this.dbs.withTenant(tenantId, async (tx) => {
      const r = await tx
        .update(contacts)
        .set({ botChatId: String(chatId), marketingOptIn: true, marketingOptInAt: new Date(), marketingOptOutAt: null })
        .where(and(eq(contacts.id, contactId), eq(contacts.channel, 'telegram')))
        .returning({ id: contacts.id });
      if (r.length === 0) return null;
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
      return t?.name ?? null;
    });
    await this.reply(
      chatId,
      shop ? `Rahmat! ${shop} sizga aksiya va yangiliklarini yuboradi. To‘xtatish uchun: /stop` : 'Havola yaroqsiz. Do‘kondan yangisini so‘rang.',
    );
    return true;
  }

  private async reply(chatId: number, text: string) {
    const token = loadEnv().TELEGRAM_BOT_TOKEN;
    if (!token) return;
    try {
      await callTelegram(token, 'sendMessage', { chat_id: chatId, text }, this.fetchImpl);
    } catch (e) {
      this.log.warn(`could not answer customer chat: ${(e as Error).message}`);
    }
  }
}

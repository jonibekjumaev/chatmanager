import { BadRequestException, HttpException, Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import IORedis from 'ioredis';
import { callTelegram } from '../channels/telegram-api';
import { loadEnv } from '../config/env';
import { REDIS } from '../queue/queue.module';
import { normalizePhone } from './phone';

export type VerificationPurpose = 'signup' | 'reset' | 'invite';

interface Session {
  phone: string;
  purpose: VerificationPurpose;
  codeHash?: string;
  codeExpiresAt?: number;
  sends: number;
}

const SESSION = (id: string) => `cm:pv:${id}`;
const TRIES = (id: string) => `cm:pv-tries:${id}`;
const CHAT = (chatId: number) => `cm:pv-chat:${chatId}`;
const SESSION_TTL = 15 * 60;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const MAX_SENDS = 3;

const hashCode = (sessionId: string, code: string) => createHash('sha256').update(`${sessionId}:${code}`).digest();

/**
 * Proves that a person controls a phone number, using our Telegram bot instead of SMS:
 *
 *   1. API: start(phone) -> a link https://t.me/<bot>?start=v_<session>
 *   2. The person taps it; the bot asks them to share their contact (Telegram's own button).
 *   3. The bot checks the shared contact is THEIR OWN account and the number they typed,
 *      then sends a 6-digit code in the chat.
 *   4. The person types the code into the website; the API checks it (5 tries, 10 minutes).
 *
 * Everything lives in Redis; the code is stored only as a hash.
 */
@Injectable()
export class PhoneVerificationService {
  private readonly log = new Logger(PhoneVerificationService.name);

  constructor(@Inject(REDIS) private readonly redis: IORedis) {}

  /** Replaceable in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  async start(phoneInput: string, purpose: VerificationPurpose) {
    const phone = normalizePhone(phoneInput);
    if (!phone) throw new BadRequestException('Telefon raqami +998 bilan boshlanishi va 9 ta raqamdan iborat bo‘lishi kerak');
    const { TELEGRAM_BOT_USERNAME } = loadEnv();
    if (!TELEGRAM_BOT_USERNAME) throw new UnprocessableEntityException('TELEGRAM_BOT_USERNAME is not set on the server');
    const sessionId = randomBytes(18).toString('base64url'); // 24 chars; with "v_" inside Telegram's 64
    const session: Session = { phone, purpose, sends: 0 };
    await this.redis.set(SESSION(sessionId), JSON.stringify(session), 'EX', SESSION_TTL);
    return {
      sessionId,
      url: `https://t.me/${TELEGRAM_BOT_USERNAME}?start=v_${sessionId}`,
      expiresInSeconds: SESSION_TTL,
    };
  }

  /**
   * Worker side. Handles "/start v_<session>" and the shared contact that follows.
   * Returns true when the update was ours.
   */
  async tryHandle(update: unknown): Promise<boolean> {
    const m = (update as {
      message?: {
        text?: string;
        chat?: { id?: number; type?: string };
        from?: { id?: number };
        contact?: { phone_number?: string; user_id?: number };
      };
    })?.message;
    if (!m || m.chat?.type !== 'private' || typeof m.chat.id !== 'number') return false;
    const chatId = m.chat.id;

    const start = m.text?.match(/^\/start(?:@\w+)?\s+v_([A-Za-z0-9_-]{16,64})$/);
    if (start) {
      const session = await this.load(start[1]);
      if (!session) {
        await this.reply(chatId, 'Havola eskirgan. Saytdan yangisini oling.');
        return true;
      }
      await this.redis.set(CHAT(chatId), start[1], 'EX', SESSION_TTL);
      await this.reply(chatId, 'Telefon raqamingizni tasdiqlash uchun pastdagi tugmani bosing.', {
        keyboard: [[{ text: '📱 Telefon raqamini yuborish', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      });
      return true;
    }

    if (m.contact) {
      const sessionId = await this.redis.get(CHAT(chatId));
      if (!sessionId) return false; // not part of a verification: let the normal path ignore it
      const session = await this.load(sessionId);
      if (!session) {
        await this.reply(chatId, 'Havola eskirgan. Saytdan yangisini oling.');
        return true;
      }
      // Telegram fills contact.user_id with the owner of the shared contact: it must be this very person,
      // otherwise anyone could forward somebody else's contact card.
      const own = m.contact.user_id !== undefined && m.contact.user_id === m.from?.id;
      const phone = normalizePhone(m.contact.phone_number ?? '');
      if (!own) {
        await this.reply(chatId, 'Faqat o‘zingizning raqamingizni yuboring (tugma orqali).');
        return true;
      }
      if (phone !== session.phone) {
        await this.reply(chatId, 'Bu raqam saytda yozgan raqamingizga mos kelmadi. Saytda to‘g‘ri raqamni kiriting.');
        return true;
      }
      if (session.sends >= MAX_SENDS) {
        await this.reply(chatId, 'Kod juda ko‘p marta so‘raldi. Saytdan yangi havola oling.');
        return true;
      }
      const code = String(randomInt(100000, 1000000));
      session.codeHash = hashCode(sessionId, code).toString('hex');
      session.codeExpiresAt = Date.now() + CODE_TTL_MS;
      session.sends += 1;
      await this.redis.set(SESSION(sessionId), JSON.stringify(session), 'KEEPTTL');
      await this.redis.del(TRIES(sessionId));
      await this.reply(
        chatId,
        `Tasdiqlash kodi: <b>${code}</b>\nKod 10 daqiqa amal qiladi. Uni hech kimga bermang.`,
        { remove_keyboard: true },
      );
      return true;
    }
    return false;
  }

  /**
   * Check a code WITHOUT using it up (so the caller can still reject the request, e.g. "phone already
   * registered", and the person keeps their code). Returns the verified phone. Wrong codes count:
   * after 5 the session is gone.
   */
  async check(sessionId: string, purpose: VerificationPurpose, code: string): Promise<string> {
    const bad = () => new BadRequestException('Kod noto‘g‘ri yoki eskirgan');
    const session = await this.load(sessionId);
    if (!session || session.purpose !== purpose || !session.codeHash || !session.codeExpiresAt) throw bad();
    if (session.codeExpiresAt < Date.now()) throw bad();

    const tries = await this.redis.incr(TRIES(sessionId));
    if (tries === 1) await this.redis.expire(TRIES(sessionId), SESSION_TTL);
    if (tries > MAX_TRIES) {
      await this.destroy(sessionId);
      throw new HttpException('Juda ko‘p urinish. Yangi kod oling.', 429);
    }
    const expected = Buffer.from(session.codeHash, 'hex');
    const given = hashCode(sessionId, code);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw bad();
    return session.phone;
  }

  /** Use the session up. True for exactly one caller. */
  async consume(sessionId: string): Promise<boolean> {
    await this.redis.del(TRIES(sessionId));
    return (await this.redis.del(SESSION(sessionId))) === 1;
  }

  private async destroy(sessionId: string) {
    await this.redis.del(SESSION(sessionId), TRIES(sessionId));
  }

  private async load(sessionId: string): Promise<Session | null> {
    const raw = await this.redis.get(SESSION(sessionId));
    return raw ? (JSON.parse(raw) as Session) : null;
  }

  private async reply(chatId: number, text: string, replyMarkup?: Record<string, unknown>) {
    const token = loadEnv().TELEGRAM_BOT_TOKEN;
    if (!token) return;
    try {
      await callTelegram(
        token,
        'sendMessage',
        { chat_id: chatId, text, parse_mode: 'HTML', ...(replyMarkup ? { reply_markup: replyMarkup } : {}) },
        this.fetchImpl,
      );
    } catch (e) {
      this.log.warn(`could not message verification chat: ${(e as Error).message}`);
    }
  }
}

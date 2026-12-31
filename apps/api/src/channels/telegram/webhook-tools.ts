import { callTelegram } from '../telegram-api';

/**
 * The updates our bot needs: `message` (owner link, phone verification, campaigns opt-in),
 * `business_message` (customers and the owner's phone replies) and `business_connection` (self-serve connect).
 */
export const REQUIRED_UPDATES = ['message', 'business_message', 'business_connection'] as const;
export const WEBHOOK_PATH = '/webhooks/telegram';

export type Level = 'ok' | 'warn' | 'fail';
export interface Check {
  level: Level;
  text: string;
}

interface Me {
  id: number;
  username?: string;
  can_connect_to_business?: boolean;
}
interface WebhookInfo {
  url?: string;
  pending_update_count?: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
}

export interface DoctorEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  NODE_ENV?: string;
  TELEGRAM_DEV_PLAIN_CONNECTION?: string;
}

/** Looks at the bot as Telegram sees it and says in plain Uzbek what is wrong. Never prints the token. */
export async function diagnose(env: DoctorEnv, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<Check[]> {
  const out: Check[] = [];
  const add = (level: Level, text: string) => out.push({ level, text });

  if (!env.TELEGRAM_BOT_TOKEN) {
    add('fail', 'TELEGRAM_BOT_TOKEN yo‘q. @BotFather’dan token olib .env ga yozing.');
    return out;
  }
  add('ok', 'TELEGRAM_BOT_TOKEN o‘rnatilgan.');
  if (!env.TELEGRAM_WEBHOOK_SECRET || env.TELEGRAM_WEBHOOK_SECRET.length < 8) add('fail', 'TELEGRAM_WEBHOOK_SECRET yo‘q yoki juda qisqa (kamida 8 belgi).');
  if (!env.TELEGRAM_BOT_USERNAME) add('fail', 'TELEGRAM_BOT_USERNAME yo‘q (@ belgisiz yozing). Telefonni tasdiqlash va ulash havolalari shusiz ishlamaydi.');
  if (env.TELEGRAM_DEV_PLAIN_CONNECTION) add(env.NODE_ENV === 'production' ? 'fail' : 'warn', 'TELEGRAM_DEV_PLAIN_CONNECTION yoqilgan: bu faqat sinov uchun, haqiqiy pilotda o‘chiring.');

  let me: Me;
  try {
    me = await callTelegram<Me>(env.TELEGRAM_BOT_TOKEN, 'getMe', {}, fetchImpl);
  } catch (e) {
    add('fail', `Token Telegram’da ishlamadi (${(e as Error).message}). Token noto‘g‘ri yoki revoke qilingan bo‘lishi mumkin.`);
    return out;
  }
  add('ok', `Bot topildi: @${me.username ?? '?'}.`);
  if (env.TELEGRAM_BOT_USERNAME && me.username && env.TELEGRAM_BOT_USERNAME.toLowerCase() !== me.username.toLowerCase()) {
    add('fail', `TELEGRAM_BOT_USERNAME (${env.TELEGRAM_BOT_USERNAME}) tokenning boti (@${me.username}) bilan mos emas.`);
  }
  if (me.can_connect_to_business === true) add('ok', 'Bot Telegram Business’ga ulanishi mumkin.');
  else add('fail', 'Botda Business rejimi yoqilmagan. @BotFather → /mybots → botni tanlang → Bot Settings → Business Mode → yoqing. Usiz egasi botni Chatbotlar ro‘yxatida topa olmaydi.');

  let info: WebhookInfo;
  try {
    info = await callTelegram<WebhookInfo>(env.TELEGRAM_BOT_TOKEN, 'getWebhookInfo', {}, fetchImpl);
  } catch (e) {
    add('fail', `Webhook ma’lumotini olib bo‘lmadi: ${(e as Error).message}`);
    return out;
  }
  if (!info.url) {
    add('fail', 'Webhook o‘rnatilmagan. `pnpm --filter @chatmanager/api telegram:webhook set https://<manzil>` bilan o‘rnating.');
    return out;
  }
  if (!info.url.startsWith('https://')) add('fail', `Webhook https emas: ${info.url}`);
  else add('ok', `Webhook: ${info.url}`);
  if (!info.url.endsWith(WEBHOOK_PATH)) add('warn', `Webhook manzili ${WEBHOOK_PATH} bilan tugamaydi. API shu yo‘lda kutadi.`);

  const allowed = info.allowed_updates ?? [];
  if (allowed.length === 0) {
    add('warn', 'allowed_updates belgilanmagan (Telegram standarti). Business xabarlari kelishi uchun `telegram:webhook set` bilan aniq belgilang.');
  } else {
    const missing = REQUIRED_UPDATES.filter((u) => !allowed.includes(u));
    if (missing.length) add('fail', `allowed_updates ichida yo‘q: ${missing.join(', ')}. \`telegram:webhook set\` ni qayta ishga tushiring.`);
    else add('ok', 'allowed_updates to‘g‘ri.');
  }
  if ((info.pending_update_count ?? 0) > 0) add('warn', `${info.pending_update_count} ta update navbatda turibdi: API/worker ishlayaptimi? Webhook javob bermayotgan bo‘lishi mumkin.`);
  if (info.last_error_message && info.last_error_date) {
    const ageMin = Math.round((now - info.last_error_date * 1000) / 60_000);
    // An old error that was fixed since then is noise; a recent one is the answer to "why nothing arrives".
    add(ageMin <= 60 ? 'fail' : 'warn', `Telegram oxirgi marta ${ageMin} daqiqa oldin webhook’ga yuborolmadi: “${info.last_error_message}”.`);
  } else {
    add('ok', 'Webhook xatosi yo‘q.');
  }
  return out;
}

export async function setWebhook(env: DoctorEnv, baseUrl: string, fetchImpl: typeof fetch = fetch, dropPending = false) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) throw new Error('TELEGRAM_BOT_TOKEN va TELEGRAM_WEBHOOK_SECRET kerak');
  const url = `${baseUrl.replace(/\/+$/, '').replace(new RegExp(`${WEBHOOK_PATH}$`), '')}${WEBHOOK_PATH}`;
  if (!url.startsWith('https://')) throw new Error('Webhook manzili https:// bilan boshlanishi kerak');
  await callTelegram(
    env.TELEGRAM_BOT_TOKEN,
    'setWebhook',
    { url, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: [...REQUIRED_UPDATES], drop_pending_updates: dropPending },
    fetchImpl,
  );
  return url;
}

export async function deleteWebhook(env: DoctorEnv, fetchImpl: typeof fetch = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN kerak');
  await callTelegram(env.TELEGRAM_BOT_TOKEN, 'deleteWebhook', {}, fetchImpl);
}

export const ICON: Record<Level, string> = { ok: '✅', warn: '⚠️ ', fail: '❌' };

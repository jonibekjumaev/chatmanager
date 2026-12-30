'use client';

import type { PhoneSession } from '@/lib/types';

/**
 * Shown after the phone number was sent. We have no SMS: the person opens our Telegram bot,
 * taps "share phone" and the bot writes them a 6-digit code to type below.
 */
export function TelegramStep({ session }: { session: PhoneSession }) {
  return (
    <div className="tg-step" role="group" aria-label="Telegram orqali tasdiqlash">
      <p className="small">
        <strong>1.</strong> Telegram’ni oching:
      </p>
      <a className="btn" href={session.url} target="_blank" rel="noreferrer">
        Telegram’da ochish
      </a>
      <p className="small">
        <strong>2.</strong> Botda “Telefon raqamini yuborish” tugmasini bosing (o‘zingizning raqamingiz bo‘lishi kerak).
      </p>
      <p className="small">
        <strong>3.</strong> Bot yuborgan 6 xonali kodni pastga yozing. Kod 10 daqiqa amal qiladi.
      </p>
    </div>
  );
}

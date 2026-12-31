import type { Conversation, Message } from './types';

type Tr = (key: string) => string;
const same: Tr = (k) => k;

export function displayName(c: Conversation, t: Tr = same): string {
  return c.contact.name?.trim() || c.contact.phone || t('Noma‘lum mijoz');
}

/** Today: "14:05". Earlier: "12.03". Bad input: "". */
export function shortTime(iso: string | null, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === now.toDateString();
  const p = (n: number) => String(n).padStart(2, '0');
  return sameDay ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getDate())}.${p(d.getMonth() + 1)}`;
}

/** What to show for a message that may be a voice note or a file instead of text. */
export function messageBody(m: Message, t: Tr = same): string {
  if (m.text) return m.text;
  if (m.transcript) return `🎤 ${m.transcript}`;
  const a = m.attachments;
  if (Array.isArray(a) && a.some((x) => x?.type === 'voice')) return `🎤 ${t('Ovozli xabar')}`;
  if (Array.isArray(a) && a.length > 0) return `📎 ${t('Fayl')}`;
  return '…';
}

export const MODE_LABEL = { ai: 'AI', human: 'Operator', paused: 'Pauza' } as const;
export const CHANNEL_LABEL: Record<string, string> = { telegram: 'Telegram', instagram: 'Instagram' };

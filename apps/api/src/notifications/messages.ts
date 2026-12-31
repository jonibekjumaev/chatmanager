/**
 * Texts sent to the shop owner. Telegram parse_mode=HTML: every piece of customer-written
 * text is escaped, otherwise a customer could inject markup (or break the message) by
 * naming themselves "<b>".
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Telegram allows 4096 characters; stay well below and never cut inside an entity. */
function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export interface LeadMessageInput {
  name: string;
  phone: string;
  product: string | null;
  note: string | null;
  channel: string;
  chatUrl: string | null;
}
export function leadMessage(i: LeadMessageInput): string {
  const lines = [
    '🆕 <b>Yangi buyurtma (lead)</b>',
    `👤 ${escapeHtml(clip(i.name, 100))}`,
    `📞 ${escapeHtml(i.phone)}`,
  ];
  if (i.product) lines.push(`🛍 ${escapeHtml(clip(i.product, 150))}`);
  if (i.note) lines.push(`📝 ${escapeHtml(clip(i.note, 600))}`);
  lines.push(`💬 Kanal: ${escapeHtml(i.channel)}`);
  if (i.chatUrl) lines.push(`<a href="${escapeHtml(i.chatUrl)}">Suhbatni ochish</a>`);
  return lines.join('\n');
}

export interface HandoffMessageInput {
  customer: string;
  reason: string;
  lastMessage: string | null;
  channel: string;
  chatUrl: string | null;
}
export function handoffMessage(i: HandoffMessageInput): string {
  const lines = [
    '🙋 <b>Mijoz odam bilan gaplashmoqchi</b>',
    `👤 ${escapeHtml(clip(i.customer, 100))}`,
    `❗ Sabab: ${escapeHtml(clip(i.reason, 300))}`,
  ];
  if (i.lastMessage) lines.push(`💬 «${escapeHtml(clip(i.lastMessage, 300))}»`);
  lines.push(`Kanal: ${escapeHtml(i.channel)}. AI javob berishni to'xtatdi, mijoz sizni kutmoqda.`);
  if (i.chatUrl) lines.push(`<a href="${escapeHtml(i.chatUrl)}">Suhbatni ochish</a>`);
  return lines.join('\n');
}

/** The trial or paid period ended: the AI stopped answering. Sent once per period end. */
export function subscriptionExpiredMessage(shop: string, wasTrial: boolean): string {
  return [
    `⚠️ <b>${escapeHtml(clip(shop, 100))}</b>: ${wasTrial ? 'sinov muddati' : 'obuna muddati'} tugadi.`,
    'AI mijozlarga javob berishni to\'xtatdi. Suhbatlar va ma\'lumotlaringiz saqlanadi, siz o\'zingiz javob bera olasiz.',
    'AI ni qayta yoqish uchun to\'lov qilib, administrator bilan bog\'laning.',
  ].join('\n');
}

export function testMessage(shop: string): string {
  return `✅ <b>${escapeHtml(clip(shop, 100))}</b>: bildirishnomalar ulandi. Yangi buyurtmalar shu yerga keladi.`;
}

export function linkedMessage(shop: string): string {
  return `✅ Ulandi! <b>${escapeHtml(clip(shop, 100))}</b> uchun yangi buyurtmalar va operator kerak bo'lgan suhbatlar shu chatga keladi.`;
}

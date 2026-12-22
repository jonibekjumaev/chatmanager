import type { Audience, SegmentKey } from '@/lib/types';

export const SEGMENT_LABEL: Record<SegmentKey, string> = {
  champions: 'Eng yaxshi mijozlar',
  loyal: 'Doimiy mijozlar',
  new: 'Yangi mijozlar',
  one_time: 'Bir marta olganlar',
  at_risk: 'Yo‘qolish xavfi',
  lost: 'Yo‘qolgan mijozlar',
  none: 'Hali xarid qilmaganlar',
};
/** The rule behind each segment, shown to the owner so a label is never a mystery. */
export const SEGMENT_HINT: Record<SegmentKey, string> = {
  champions: '3 va undan ko‘p xarid, oxirgisi 45 kun ichida',
  loyal: '2 va undan ko‘p xarid, oxirgisi 90 kun ichida',
  new: 'Birinchi xarid 30 kun ichida',
  one_time: 'Bitta xarid, 31–180 kun oldin',
  at_risk: '2 va undan ko‘p xarid, lekin 90 kundan beri kelmagan',
  lost: '180 kundan ortiq xarid qilmagan',
  none: 'Hali bitta ham yakunlangan buyurtmasi yo‘q',
};
export const SEGMENT_ORDER: SegmentKey[] = ['champions', 'loyal', 'new', 'one_time', 'at_risk', 'lost', 'none'];
export const audienceLabel = (a: Audience) => (a === 'all' ? 'Hamma rozi bo‘lgan mijozlar' : SEGMENT_LABEL[a]);
export const money = (n: number) => `${n.toLocaleString('uz-UZ')} so‘m`;

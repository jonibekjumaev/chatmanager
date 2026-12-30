/** Same rule as the API: +998 and nine digits, however the person typed it. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[\s()\-.]/g, '').replace(/^\+/, '');
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 9) return `+998${digits}`;
  if (digits.length === 12 && digits.startsWith('998')) return `+${digits}`;
  return null;
}

export const PHONE_ERROR = 'Telefon raqami to‘g‘ri emas. Masalan: 90 123 45 67';

/**
 * Phone numbers are stored as +998XXXXXXXXX (Uzbekistan only for now).
 * Accepts what people actually type: "90 123 45 67", "998901234567", "+998 (90) 123-45-67".
 * Returns null when it is not a valid Uzbek number.
 */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[\s()\-.]/g, '').replace(/^\+/, '');
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 9) return `+998${digits}`;
  if (digits.length === 12 && digits.startsWith('998')) return `+${digits}`;
  return null;
}

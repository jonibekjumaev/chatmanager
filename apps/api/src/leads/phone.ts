/**
 * Normalize an Uzbek phone number to +998XXXXXXXXX.
 * Accepts "+998 90 123 45 67", "998901234567", "90 123 45 67", "(90) 123-45-67".
 * Returns null when it is not a plausible Uzbek number, so the AI must ask again
 * instead of saving garbage.
 */
const SUBSCRIBER = /^(20|33|50|55|6[1-9]|7[0-9]|88|9[0-9])\d{7}$/;

export function normalizeUzPhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  const national =
    digits.length === 12 && digits.startsWith('998')
      ? digits.slice(3)
      : digits.length === 9
        ? digits
        : null;
  if (!national || !SUBSCRIBER.test(national)) return null;
  return `+998${national}`;
}

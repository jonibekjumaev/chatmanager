import { describe, expect, it } from 'vitest';
import { normalizePhone } from '../src/accounts/phone';
import { slugBase } from '../src/accounts/signup.service';

describe('normalizePhone', () => {
  it.each([
    ['+998901234567', '+998901234567'],
    ['998901234567', '+998901234567'],
    ['90 123 45 67', '+998901234567'],
    ['+998 (90) 123-45-67', '+998901234567'],
    ['901234567', '+998901234567'],
  ])('%s -> %s', (input, out) => expect(normalizePhone(input)).toBe(out));

  it.each(['', '12345', '+79001234567', '+99890123456', '+9989012345678', 'abc', '90123456a'])('rejects %s', (input) =>
    expect(normalizePhone(input)).toBeNull(),
  );
});

describe('slugBase', () => {
  it('keeps latin names and falls back for other scripts', () => {
    expect(slugBase('Termiz Tort!')).toBe('termiz-tort');
    expect(slugBase('Термиз торт')).toBe('shop');
  });
});

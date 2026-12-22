import { describe, expect, it } from 'vitest';
import { messageBody } from '@/lib/format';
import { msg } from './helpers';

describe('messageBody', () => {
  it('shows text, then a transcript, then a voice or file marker', () => {
    expect(messageBody(msg({ id: 'm', seq: 1, text: 'Salom' }))).toBe('Salom');
    expect(messageBody(msg({ id: 'm', seq: 1, text: null, transcript: 'Tort bormi?' }))).toBe('🎤 Tort bormi?');
    expect(messageBody(msg({ id: 'm', seq: 1, text: null, transcript: null, attachments: [{ type: 'voice', ref: 'f' }] }))).toBe('🎤 Ovozli xabar');
    expect(messageBody(msg({ id: 'm', seq: 1, text: null, transcript: null, attachments: [{ type: 'image', ref: 'f' }] }))).toBe('📎 Fayl');
    expect(messageBody(msg({ id: 'm', seq: 1, text: null, transcript: null, attachments: null }))).toBe('…');
  });
});

import { describe, expect, it } from 'vitest';
import { telegramToInbound } from '../src/channels/telegram/telegram.adapter';

const base = {
  update_id: 1,
  business_message: {
    message_id: 10,
    business_connection_id: 'bc1',
    from: { id: 555, first_name: 'Ali', last_name: 'V', username: 'ali' },
    chat: { id: 555 },
    date: 1_700_000_000,
    text: 'Praga torti narxi?',
  },
};

describe('telegramToInbound', () => {
  it('maps a customer text message to the common shape', () => {
    const m = telegramToInbound(base)!;
    expect(m).toMatchObject({
      channel: 'telegram',
      connectionId: 'bc1',
      externalChatId: '555',
      externalMessageId: '10',
      text: 'Praga torti narxi?',
      from: { externalUserId: '555', name: 'Ali V', username: 'ali' },
    });
    expect(m.sentAt.getTime()).toBe(1_700_000_000_000);
  });

  it('maps a voice message', () => {
    const u = structuredClone(base);
    delete (u.business_message as { text?: string }).text;
    Object.assign(u.business_message, { voice: { file_id: 'f1', duration: 4 } });
    expect(telegramToInbound(u)!.voice).toEqual({ fileRef: 'f1', durationSec: 4 });
  });

  it('ignores messages typed by the owner', () => {
    const u = structuredClone(base);
    u.business_message.from.id = 999; // not the customer
    expect(telegramToInbound(u)).toBeNull();
  });

  it('ignores non-business updates', () => {
    expect(telegramToInbound({ update_id: 2 })).toBeNull();
  });
});

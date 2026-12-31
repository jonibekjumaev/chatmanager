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
    const c = telegramToInbound(base);
    expect(c.kind).toBe('customer');
    const m = (c as { message: import('@chatmanager/shared').InboundMessage }).message;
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
    expect((telegramToInbound(u) as any).message.voice).toEqual({ fileRef: 'f1', durationSec: 4 });
  });

  it('an owner message typed in the Telegram app is kind owner, with the customer as contact', () => {
    const u = structuredClone(base);
    Object.assign(u.business_message, { from: { id: 999, first_name: 'Shop', username: 'owner' } });
    const c = telegramToInbound(u);
    expect(c.kind).toBe('owner');
    const m = (c as any).message;
    expect(m).toMatchObject({ externalChatId: '555', externalMessageId: '10', text: 'Praga torti narxi?', from: { externalUserId: '555' } });
    // the owner's own name must never become the customer's contact name
    expect(m.from.name).toBeUndefined();
    expect(m.from.username).toBeUndefined();
  });

  it('an owner photo with a caption keeps the caption as text and the photo as an attachment', () => {
    const u = structuredClone(base);
    Object.assign(u.business_message, { from: { id: 999 }, text: undefined, caption: 'Mana tort', photo: [{ file_id: 'small' }, { file_id: 'big' }] });
    const c = telegramToInbound(u) as any;
    expect(c.kind).toBe('owner');
    expect(c.message).toMatchObject({ text: 'Mana tort', attachments: [{ type: 'image', ref: 'big' }], from: { externalUserId: '555' } });
  });

  it('an owner voice note is an owner message too', () => {
    const u = structuredClone(base);
    Object.assign(u.business_message, { from: { id: 999 }, text: undefined, voice: { file_id: 'v1', duration: 3 } });
    const c = telegramToInbound(u) as any;
    expect(c.kind).toBe('owner');
    expect(c.message.voice).toEqual({ fileRef: 'v1', durationSec: 3 });
  });

  it('a message without a sender (service message) is ignored, never taken for the owner', () => {
    const u = structuredClone(base);
    delete (u.business_message as { from?: unknown }).from;
    expect(telegramToInbound(u)).toEqual({ kind: 'ignore', reason: 'not_business' });
  });

  it('ignores the echo of our own bot reply (sender_business_bot set)', () => {
    const u = structuredClone(base);
    Object.assign(u.business_message, { from: { id: 999 }, sender_business_bot: { id: 42, first_name: 'Bot' } });
    expect(telegramToInbound(u)).toEqual({ kind: 'ignore', reason: 'own_bot_echo' });
  });

  it('ignores non-business updates and business messages without a connection', () => {
    expect(telegramToInbound({ update_id: 2 })).toEqual({ kind: 'ignore', reason: 'not_business' });
    const u = structuredClone(base);
    delete (u.business_message as { business_connection_id?: string }).business_connection_id;
    expect(telegramToInbound(u)).toEqual({ kind: 'ignore', reason: 'not_business' });
  });
});

describe('telegramToInbound dev plain chat mode', () => {
  const plain = {
    update_id: 2,
    message: { message_id: 11, from: { id: 555, first_name: 'Ali' }, chat: { id: 555, type: 'private' }, date: 1_700_000_000, text: 'Salom' },
  };
  it('ignores plain messages when the flag is off', () => {
    expect(telegramToInbound(plain).kind).toBe('ignore');
  });
  it('treats a private bot chat as a customer chat when the flag is set', () => {
    const c = telegramToInbound(plain, 'demo-conn-1');
    expect(c.kind).toBe('customer');
    expect((c as { message: { connectionId: string } }).message.connectionId).toBe('demo-conn-1');
  });
  it('ignores groups and bots even with the flag', () => {
    expect(telegramToInbound({ ...plain, message: { ...plain.message, chat: { id: -9, type: 'group' } } }, 'x').kind).toBe('ignore');
    expect(telegramToInbound({ ...plain, message: { ...plain.message, from: { id: 555, is_bot: true } } }, 'x').kind).toBe('ignore');
  });
});

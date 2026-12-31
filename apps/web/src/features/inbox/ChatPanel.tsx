'use client';

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from '@/i18n';
import { displayName, messageBody, MODE_LABEL, shortTime, CHANNEL_LABEL } from '@/lib/format';
import { newKey } from '@/lib/id';
import type { Message, Mode } from '@/lib/types';
import { useAppDispatch, useAppSelector } from '@/store';
import {
  changeMode,
  conversationSelectors,
  fetchOlder,
  fetchThread,
  inboxActions,
  markRead,
  sendMessage,
} from './inboxSlice';

const MAX = 4000;
const MODES: Mode[] = ['ai', 'human', 'paused'];
const MODE_HINT: Record<Mode, string> = {
  ai: 'AI mijozlarga o‘zi javob beradi.',
  human: 'Faqat siz javob berasiz, AI jim.',
  paused: 'AI ham, avtomatik javob ham o‘chiq.',
};

export function ChatPanel() {
  const dispatch = useAppDispatch();
  const t = useT();
  const id = useAppSelector((s) => s.inbox.selectedId);
  const conv = useAppSelector((s) => (id ? conversationSelectors.selectById(s, id) : undefined));
  const thread = useAppSelector((s) => (id ? s.inbox.threads[id] : undefined));
  const typing = useAppSelector((s) => (id ? Boolean(s.inbox.typing[id]) : false));
  const sendError = useAppSelector((s) => s.inbox.sendError);
  const connection = useAppSelector((s) => s.inbox.connection);

  // Open: load the latest messages.
  useEffect(() => {
    if (id) void dispatch(fetchThread(id));
  }, [id, dispatch]);

  // Looking at a chat with unread messages marks it read (also when a new one arrives meanwhile).
  const unread = conv?.unreadCount ?? 0;
  const ready = thread?.status === 'ready';
  useEffect(() => {
    if (id && ready && unread > 0) void dispatch(markRead(id));
  }, [id, ready, unread, dispatch]);

  if (!id) {
    return (
      <section className="chat empty" aria-label={t('Suhbat')}>
        <p className="muted">{t('Suhbatni tanlang')}</p>
      </section>
    );
  }

  return (
    <section className="chat" aria-label={t('Suhbat')}>
      <header className="pane-head chat-head">
        <button className="back" onClick={() => dispatch(inboxActions.select(null))} aria-label={t('Ro‘yxatga qaytish')}>
          ←
        </button>
        <div className="grow">
          <strong>{conv ? displayName(conv, t) : '…'}</strong>
          <div className="muted small">
            {conv?.contact.phone ? `${conv.contact.phone} · ` : ''}
            {conv ? (CHANNEL_LABEL[conv.channel] ?? conv.channel) : ''}
          </div>
        </div>
        {conv && (
          <div className="modes" role="group" aria-label={t('Rejim')}>
            {MODES.map((m) => (
              <button
                key={m}
                className={`mode-btn${conv.mode === m ? ' on' : ''}`}
                aria-pressed={conv.mode === m}
                title={t(MODE_HINT[m])}
                onClick={() => conv.mode !== m && dispatch(changeMode({ conversationId: conv.id, mode: m }))}
              >
                {t(MODE_LABEL[m])}
              </button>
            ))}
          </div>
        )}
      </header>

      <Messages
        conversationId={id}
        items={thread?.items ?? []}
        status={thread?.status ?? 'idle'}
        error={thread?.error ?? null}
        hasMore={thread?.hasMore ?? false}
        loadingOlder={thread?.loadingOlder ?? false}
        typing={typing}
      />

      {conv?.mode === 'ai' && (
        <p className="hint small">{t('AI javob bermoqda. Yozsangiz suhbat operator rejimiga o‘tadi.')}</p>
      )}
      <Composer conversationId={id} disabled={connection === 'offline'} error={sendError} />
    </section>
  );
}

function Messages(p: {
  conversationId: string;
  items: Message[];
  status: string;
  error: string | null;
  hasMore: boolean;
  loadingOlder: boolean;
  typing: boolean;
}) {
  const dispatch = useAppDispatch();
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // follow new messages only while the user is at the bottom
  const prevHeight = useRef<number | null>(null);
  const lastSeq = p.items.at(-1)?.seq;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (prevHeight.current !== null) {
      // Older messages were added on top: keep what the user is reading where it was.
      el.scrollTop += el.scrollHeight - prevHeight.current;
      prevHeight.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastSeq, p.items.length, p.typing]);

  useEffect(() => {
    stick.current = true;
  }, [p.conversationId]);

  function onScroll() {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  return (
    <div className="messages" ref={box} onScroll={onScroll} role="log" aria-live="polite">
      {p.status === 'loading' && <p className="center-note muted">{t('Yuklanmoqda…')}</p>}
      {p.status === 'error' && (
        <div className="pad">
          <p role="alert" className="error">
            {p.error && t(p.error)}
          </p>
          <button onClick={() => dispatch(fetchThread(p.conversationId))}>{t('Qayta urinish')}</button>
        </div>
      )}
      {p.hasMore && (
        <button
          className="more"
          disabled={p.loadingOlder}
          onClick={() => {
            prevHeight.current = box.current?.scrollHeight ?? null;
            void dispatch(fetchOlder(p.conversationId));
          }}
        >
          {p.loadingOlder ? t('Yuklanmoqda…') : t('Oldingi xabarlar')}
        </button>
      )}
      {p.items.map((m) => (
        <Bubble key={m.id} m={m} />
      ))}
      {p.typing && <p className="typing muted small">{t('AI yozmoqda…')}</p>}
    </div>
  );
}

/** `sentBy` values come from the API: customer | ai | agent (a person on the shop's team). */
const WHO: Record<string, string> = { ai: 'AI', agent: 'Siz' };

function Bubble({ m }: { m: Message }) {
  const t = useT();
  const mine = m.direction === 'out';
  return (
    <div className={`bubble ${mine ? 'out' : 'in'}${m.status === 'failed' ? ' failed' : ''}`}>
      {mine && <span className="who small">{m.sentBy === 'agent' && m.via === 'channel_app' ? t('Operator (telefondan)') : m.sentBy === 'agent' && m.sentByName ? m.sentByName : (WHO[m.sentBy] ? t(WHO[m.sentBy]!) : m.sentBy)}</span>}
      <p>{messageBody(m, t)}</p>
      <span className="meta small">
        {shortTime(m.createdAt)}
        {m.status === 'pending' && ` · ${t('yuborilmoqda…')}`}
        {m.status === 'failed' && ` · ${t('yuborilmadi')}`}
      </span>
      {m.status === 'failed' && m.failReason && <span className="fail-reason small">{m.failReason}</span>}
    </div>
  );
}

function Composer({ conversationId, disabled, error }: { conversationId: string; disabled: boolean; error: string | null }) {
  const dispatch = useAppDispatch();
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = text.trim();
  // One key per attempt to send this exact text. If the answer got lost (bad network) and the owner
  // presses Send again, the server recognises the key and does not send the message twice.
  const attempt = useRef<{ text: string; key: string } | null>(null);

  // A draft belongs to one conversation.
  useEffect(() => {
    setText('');
    attempt.current = null;
  }, [conversationId]);

  async function send() {
    if (!clean || busy || disabled) return;
    setBusy(true);
    if (attempt.current?.text !== clean) attempt.current = { text: clean, key: newKey() };
    const r = await dispatch(sendMessage({ conversationId, text: clean, key: attempt.current.key }));
    setBusy(false);
    if (sendMessage.fulfilled.match(r)) {
      attempt.current = null;
      setText('');
    } // on failure keep the text so nothing is lost
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <div className="composer">
      {error && (
        <p role="alert" className="error small">
          {t(error)}
        </p>
      )}
      <div className="composer-row">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, MAX))}
          onKeyDown={onKey}
          placeholder={disabled ? t('Aloqa yo‘q…') : t('Xabar yozing (Enter — yuborish)')}
          rows={2}
          aria-label={t('Xabar')}
          disabled={disabled}
        />
        <button onClick={send} disabled={!clean || busy || disabled}>
          {t('Yuborish')}
        </button>
      </div>
    </div>
  );
}

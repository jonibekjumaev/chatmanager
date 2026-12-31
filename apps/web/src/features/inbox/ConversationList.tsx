'use client';

import { useT } from '@/i18n';
import { Avatar } from '@/features/ui/Icons';
import { displayName, MODE_LABEL, shortTime, CHANNEL_LABEL } from '@/lib/format';
import { useAppDispatch, useAppSelector } from '@/store';
import { conversationSelectors, fetchConversations, fetchMoreConversations, inboxActions } from './inboxSlice';

export function ConversationList() {
  const dispatch = useAppDispatch();
  const t = useT();
  const items = useAppSelector(conversationSelectors.selectAll);
  const { listStatus, listError, nextCursor, loadingMore, selectedId } = useAppSelector((s) => s.inbox);

  return (
    <aside className="conv-list" aria-label={t('Suhbatlar ro‘yxati')}>
      <header className="pane-head">
        <h2>{t('Suhbatlar')}</h2>
      </header>
      {listStatus === 'loading' && items.length === 0 && <p className="pad muted">{t('Yuklanmoqda…')}</p>}
      {listStatus === 'error' && items.length === 0 && (
        <div className="pad">
          <p role="alert" className="error">
            {listError && t(listError)}
          </p>
          <button onClick={() => dispatch(fetchConversations())}>{t('Qayta urinish')}</button>
        </div>
      )}
      {listStatus === 'ready' && items.length === 0 && (
        <p className="pad muted">{t('Hozircha suhbat yo‘q. Mijoz yozishi bilan shu yerda paydo bo‘ladi.')}</p>
      )}
      <ul>
        {items.map((c) => (
          <li key={c.id}>
            <button
              className={`conv${c.id === selectedId ? ' selected' : ''}`}
              aria-current={c.id === selectedId ? 'true' : undefined}
              onClick={() => dispatch(inboxActions.select(c.id))}
            >
              <Avatar name={displayName(c, t)} />
              <span className="conv-top">
                <strong className="ellipsis">{displayName(c, t)}</strong>
                <time className="muted small">{shortTime(c.lastMessageAt)}</time>
              </span>
              <span className="conv-bottom">
                <span className="ellipsis muted">{c.lastMessageText ?? ''}</span>
                {c.unreadCount > 0 && (
                  <span className="badge" aria-label={t('{n} ta o‘qilmagan', { n: c.unreadCount })}>
                    {c.unreadCount}
                  </span>
                )}
              </span>
              <span className="conv-meta">
                <span className={`chip mode-${c.mode}`}>{t(MODE_LABEL[c.mode])}</span>
                <span className="muted small">{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {nextCursor && (
        <button className="more" disabled={loadingMore} onClick={() => dispatch(fetchMoreConversations())}>
          {loadingMore ? t('Yuklanmoqda…') : t('Yana ko‘rsatish')}
        </button>
      )}
    </aside>
  );
}

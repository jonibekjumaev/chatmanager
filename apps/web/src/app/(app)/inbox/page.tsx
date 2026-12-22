'use client';

import { useEffect } from 'react';
import { ChatPanel } from '@/features/inbox/ChatPanel';
import { ConversationList } from '@/features/inbox/ConversationList';
import { fetchConversations, inboxActions } from '@/features/inbox/inboxSlice';
import { useAppDispatch, useAppSelector } from '@/store';

export default function InboxPage() {
  const dispatch = useAppDispatch();
  const selectedId = useAppSelector((s) => s.inbox.selectedId);

  useEffect(() => {
    void dispatch(fetchConversations());
    return () => {
      dispatch(inboxActions.select(null));
    };
  }, [dispatch]);

  return (
    <div className={`inbox${selectedId ? ' has-chat' : ''}`}>
      <ConversationList />
      <ChatPanel />
    </div>
  );
}

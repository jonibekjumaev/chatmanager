'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { ChatPanel } from '@/features/inbox/ChatPanel';
import { ConversationList } from '@/features/inbox/ConversationList';
import { fetchConversations, inboxActions } from '@/features/inbox/inboxSlice';
import { useAppDispatch, useAppSelector } from '@/store';

export default function InboxPage() {
  // useSearchParams needs a Suspense boundary for static rendering.
  return (
    <Suspense fallback={<p className="center-note">Yuklanmoqda…</p>}>
      <Inbox />
    </Suspense>
  );
}

function Inbox() {
  const dispatch = useAppDispatch();
  const selectedId = useAppSelector((s) => s.inbox.selectedId);
  const wanted = useSearchParams().get('c'); // e.g. the "open conversation" link on a lead

  useEffect(() => {
    void dispatch(fetchConversations());
    if (wanted && /^[0-9a-f-]{36}$/i.test(wanted)) dispatch(inboxActions.select(wanted));
    return () => {
      dispatch(inboxActions.select(null));
    };
  }, [dispatch, wanted]);

  return (
    <div className={`inbox${selectedId ? ' has-chat' : ''}`}>
      <ConversationList />
      <ChatPanel />
    </div>
  );
}

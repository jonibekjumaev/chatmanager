import { io, type Socket } from 'socket.io-client';
import type { Conversation, Message } from '@/lib/types';
import type { AppDispatch, RootState } from '@/store';
import { loggedOut } from '@/features/auth/authSlice';
import { uiActions } from '@/features/ui/uiSlice';
import { baseApi } from '@/store/baseApi';
import { fetchConversations, fetchThread, fillGap, inboxActions } from './inboxSlice';

const TYPING_TTL_MS = 45_000;

type SocketLike = Pick<Socket, 'on' | 'disconnect' | 'connect'> & { auth: unknown };
type Factory = (url: string, token: string) => SocketLike;

const defaultFactory: Factory = (url, token) =>
  io(url, { auth: { token }, transports: ['websocket'], reconnectionDelayMax: 10_000 }) as unknown as SocketLike;

/**
 * Connects the Socket.IO stream to the store. Events are only hints: the database is the
 * truth. After every (re)connect we refetch the list and the open conversation, so
 * anything missed while offline is filled in over REST.
 */
export function startRealtime(
  url: string,
  token: string,
  dispatch: AppDispatch,
  getState: () => RootState,
  factory: Factory = defaultFactory,
): () => void {
  const socket = factory(url, token);
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let everConnected = false;

  socket.on('connect', () => {
    dispatch(inboxActions.setConnection('online'));
    // Leads or notification results may have changed while we were away.
    if (everConnected) dispatch(baseApi.util.invalidateTags(['Leads', 'Notify']));
    void dispatch(fetchConversations());
    const id = getState().inbox.selectedId;
    if (id) {
      // First connect: the thread may not be loaded yet. Later: fill only what was missed.
      const t = getState().inbox.threads[id];
      if (t && t.status === 'ready' && everConnected) void dispatch(fillGap(id));
      else void dispatch(fetchThread(id));
    }
    everConnected = true;
  });
  socket.on('disconnect', () => dispatch(inboxActions.setConnection('offline')));
  socket.on('connect_error', (err: Error) => {
    dispatch(inboxActions.setConnection('offline'));
    // The server refuses a bad or expired token: do not retry forever with it.
    if (err.message === 'unauthorized') {
      socket.disconnect();
      dispatch(loggedOut());
    }
  });

  socket.on('conversation:updated', (d: { conversation: Conversation }) => {
    dispatch(inboxActions.conversationUpdated(d.conversation));
  });
  socket.on('message:new', (d: { conversationId: string; message: Message }) => {
    dispatch(inboxActions.messageReceived(d));
  });
  socket.on('message:updated', (d: { conversationId: string; message: Message }) => {
    dispatch(inboxActions.messageReceived(d));
  });
  // A new lead: refresh the Leads list wherever it is cached, and tell the owner.
  socket.on('lead:new', (d: { lead: { name: string; phone: string } }) => {
    dispatch(baseApi.util.invalidateTags(['Leads']));
    dispatch(uiActions.toast(`Yangi buyurtma: ${d.lead.name}, ${d.lead.phone}`));
  });
  socket.on('lead:updated', () => dispatch(baseApi.util.invalidateTags(['Leads'])));
  // The owner was NOT told about a lead or handoff (bot blocked, chat not connected...).
  socket.on('notify:failed', (d: { kind: string; reason: string }) => {
    dispatch(baseApi.util.invalidateTags(['Notify']));
    dispatch(uiActions.toast(`Egaga xabar yuborilmadi (${d.kind}): ${d.reason}`, 'error'));
  });
  socket.on('ai:typing', (d: { conversationId: string }) => {
    dispatch(inboxActions.aiTyping(d.conversationId));
    // If the reply never comes (worker died), do not show "typing" forever.
    clearTimeout(timers.get(d.conversationId));
    timers.set(
      d.conversationId,
      setTimeout(() => dispatch(inboxActions.typingExpired(d.conversationId)), TYPING_TTL_MS),
    );
  });

  return () => {
    timers.forEach(clearTimeout);
    socket.disconnect();
  };
}

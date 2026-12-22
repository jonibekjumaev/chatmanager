/** Shapes returned by the API (apps/api/src/events/events.service.ts is the source of truth). */
export type Mode = 'ai' | 'human' | 'paused';

export interface Conversation {
  id: string;
  channel: string;
  mode: Mode;
  lastMessageAt: string | null;
  lastMessageText: string | null;
  unreadCount: number;
  contact: { id: string; name: string | null; phone: string | null };
}

export interface Message {
  id: string;
  seq: number;
  conversationId: string;
  direction: 'in' | 'out';
  sentBy: 'customer' | 'ai' | 'agent' | string;
  text: string | null;
  transcript: string | null;
  attachments: unknown;
  status: 'received' | 'pending' | 'sent' | 'failed' | string;
  createdAt: string;
}

export interface AuthUser {
  id: string;
  name: string;
  role: 'owner' | 'agent';
}

export interface LoginResponse {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

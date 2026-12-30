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
  /** Why an outbound message was not sent (e.g. the Instagram 24-hour window). */
  failReason?: string | null;
  /** Where a human reply came from: dashboard | channel_app (owner's phone). */
  via?: 'dashboard' | 'channel_app' | string | null;
  /** Name of the team member who wrote a dashboard reply. */
  sentByName?: string | null;
  createdAt: string;
}

export interface AuthUser {
  id: string;
  name: string;
  role: 'owner' | 'operator';
}

export interface LoginResponse {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  user: AuthUser;
}
/** A person in several shops chooses one; the token proves the password was right. */
export interface ShopChoice {
  status: 'choose_shop';
  selectionToken: string;
  shops: { membershipId: string; name: string; role: 'owner' | 'operator' }[];
}
/** Phone verification through the Telegram bot: open `url`, share the contact, get a 6-digit code. */
export interface PhoneSession {
  sessionId: string;
  url: string;
  expiresInSeconds: number;
}
export interface TeamMember {
  id: string;
  userId: string;
  name: string;
  phone: string | null;
  role: 'owner' | 'operator';
  status: 'active' | 'removed';
  createdAt: string;
}
export interface Invitation {
  id: string;
  role: 'owner' | 'operator';
  expiresAt: string;
  createdAt: string;
}
export interface CreatedInvitation {
  id: string;
  role: 'owner' | 'operator';
  token: string;
  url: string;
  expiresAt: string;
}
export interface InvitePreview {
  shopName: string;
  role: 'owner' | 'operator';
  expiresAt: string;
}

export type LeadStatus = 'new' | 'contacted' | 'won' | 'lost';
export interface Lead {
  id: string;
  conversationId: string | null;
  name: string;
  phone: string;
  productId: string | null;
  note: string | null;
  status: LeadStatus;
  createdAt: string;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Product {
  id: string;
  sku: string | null;
  name: string;
  category: string | null;
  price: string | null;
  description: string | null;
  sizes: string[] | null;
  ingredients: string[] | null;
  /** null = the shop did not say; [] = the shop says there are none */
  allergens: string[] | null;
  tags: string[] | null;
  images: string[] | null;
  isAvailable: boolean;
  searchable: boolean;
  updatedAt: string;
}
export type ProductInput = Partial<Omit<Product, 'id' | 'searchable' | 'updatedAt'>> & { name: string };

export const IMPORT_FIELDS = ['name', 'sku', 'category', 'price', 'description', 'sizes', 'ingredients', 'allergens', 'tags', 'images', 'available'] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export interface RowIssue {
  row: number;
  field?: ImportField;
  severity: 'error' | 'warning';
  message: string;
}
export interface ImportPreview {
  id: string;
  filename: string;
  status: 'draft' | 'committed' | string;
  headers: string[];
  mapping: Record<ImportField, number | null>;
  missingRequired: string[];
  totalRows: number;
  validRows: number;
  invalidRows: number;
  warningRows: number;
  willCreate: number;
  willUpdate: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  sample: Record<string, unknown>[];
  result: unknown;
}
export interface ImportResult {
  created: number;
  updated: number;
  unchanged: number;
  skippedInvalid: number;
  markedUnavailable: number;
  embeddingQueued: boolean;
}

export interface AgentConfig {
  businessName: string;
  tone: string | null;
  languages: ('uz' | 'ru')[];
  rules: string[];
  handoffConditions: string[];
  workingHours: string | null;
  /** The shop's own AI script (how it talks, what to say). */
  script: string | null;
  /** Things the AI must never say or promise. */
  forbidden: string[];
  /** Minutes of silence after which a chat in human mode goes back to the AI. null = never. */
  autoReturnMinutes: number | null;
  version: number;
}
export type AgentConfigInput = Omit<AgentConfig, 'version'>;

export interface PlaygroundToolCall {
  name: string;
  input: unknown;
  isError: boolean;
  result: string;
}
export type PlaygroundResponse =
  | { status: 'replied'; reply: string; toolCalls: PlaygroundToolCall[]; handoff: string | null; model: string }
  | { status: 'failed'; reason: string; toolCalls?: PlaygroundToolCall[]; handoff?: string | null };

export interface NotifySettings {
  channel: 'telegram' | 'call';
  phone: string | null;
  telegramConnected: boolean;
  botConfigured: boolean;
  canLink: boolean;
}
export interface NotifyHistoryItem {
  id: string;
  kind: 'lead' | 'handoff' | 'test' | string;
  status: 'pending' | 'sent' | 'failed' | string;
  channel: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface AiUsage {
  /** YYYY-MM (UTC) */
  month: string;
  used: number;
  /** 0 = unlimited */
  limit: number;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
}
export interface KnowledgeList {
  items: KnowledgeItem[];
  limits: { title: number; content: number; perShop: number };
}

export type SegmentKey = 'champions' | 'loyal' | 'new' | 'one_time' | 'at_risk' | 'lost' | 'none';
export interface SegmentSummary {
  key: SegmentKey;
  customers: number;
  /** Customers a campaign can reach (agreed to messages and linked to the bot). */
  reachable: number;
}
export interface Customer {
  id: string;
  name: string | null;
  phone: string | null;
  channel: string;
  notes: string | null;
  createdAt: string;
  orders: number;
  totalSpent: number;
  lastOrderAt: string | null;
  segment: Exclude<SegmentKey, 'none'> | null;
  marketingOptIn: boolean;
  canReceiveCampaigns: boolean;
}
export type OrderStatus = 'new' | 'done' | 'cancelled';
export interface Order {
  id: string;
  contactId: string;
  leadId: string | null;
  amount: number;
  status: OrderStatus;
  orderedAt: string;
  note: string | null;
}
export interface CustomerDetail extends Customer {
  orderList: Order[];
}
export type Audience = 'all' | SegmentKey;
export interface Campaign {
  id: string;
  name: string;
  text: string;
  audience: Audience;
  status: 'draft' | 'sending' | 'done' | 'cancelled';
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  stats: { total: number; pending: number; sent: number; failed: number; skipped: number };
}

import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  /** trial | basic | pro. Whether the AI may answer is decided by subscription.ts from this and the two dates. */
  plan: text('plan').notNull().default('trial'),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }).notNull().defaultNow(),
  /** End of the paid period, set by the admin script. */
  paidUntil: timestamp('paid_until', { withTimezone: true }),
  status: text('status').notNull().default('active'),
  notifyChannel: text('notify_channel').notNull().default('telegram'),
  ownerTelegramChatId: text('owner_telegram_chat_id'),
  /** The owner closed the setup checklist. */
  onboardingDismissedAt: timestamp('onboarding_dismissed_at', { withTimezone: true }),
  /** For the optional phone-call notification (a stub for now). Stored as +998XXXXXXXXX. */
  ownerPhone: text('owner_phone'),
  /** Monthly AI token budget (input + output). null = the server default, 0 = unlimited. */
  monthlyTokenLimit: bigint('monthly_token_limit', { mode: 'number' }),
  createdAt: createdAt(),
});

/** A person. Global: one phone number is one user, who can work in several shops (see memberships). */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** +998XXXXXXXXX. Null only for accounts that existed before phone sign-up. */
    phone: text('phone'),
    phoneVerifiedAt: timestamp('phone_verified_at', { withTimezone: true }),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    status: text('status').notNull().default('active'), // active | disabled
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_phone_idx').on(t.phone)],
);

/** A person's place in one shop. Removing someone sets status 'removed'; their sessions end at once. */
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('operator'), // owner | operator
    status: text('status').notNull().default('active'), // active | removed
    /** Temporary: shop-local login until phone login (item 1c). */
    login: text('login'),
    createdAt: createdAt(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [unique().on(t.tenantId, t.userId), unique().on(t.tenantId, t.login), index('memberships_user_idx').on(t.userId)],
);

export const channelConnections = pgTable(
  'channel_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    channel: text('channel').notNull(),
    connectionId: text('connection_id').notNull(),
    tokenEncrypted: text('token_encrypted'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.channel, t.connectionId)],
);

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    channel: text('channel').notNull(),
    externalUserId: text('external_user_id').notNull(),
    name: text('name'),
    phone: text('phone'),
    /** Free notes of the owner about this customer. */
    notes: text('notes'),
    /**
     * The customer's private chat with OUR bot (not the business chat). Only known after they
     * tapped the opt-in link; without it the bot cannot message them.
     */
    botChatId: text('bot_chat_id'),
    marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
    marketingOptInAt: timestamp('marketing_opt_in_at', { withTimezone: true }),
    marketingOptOutAt: timestamp('marketing_opt_out_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.tenantId, t.channel, t.externalUserId),
    index('contacts_bot_chat_idx').on(t.botChatId),
    index('contacts_tenant_phone_idx').on(t.tenantId, t.phone),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    channel: text('channel').notNull(),
    externalChatId: text('external_chat_id').notNull(),
    /** Channel connection used to reply (Telegram business_connection_id). */
    connectionId: text('connection_id').notNull(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id),
    mode: text('mode').notNull().default('ai'), // ai | human | paused
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    lastMessageText: text('last_message_text'),
    unreadCount: integer('unread_count').notNull().default(0),
    handoffReason: text('handoff_reason'),
    handoffAt: timestamp('handoff_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.tenantId, t.channel, t.externalChatId),
    index('conversations_inbox_idx').on(t.tenantId, t.lastMessageAt.desc()),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Arrival order; used as the pagination / gap-fill cursor. */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    tenantId: tenantId(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id),
    channel: text('channel').notNull(),
    /** Null for an outbound message until the channel confirms the send. */
    externalMessageId: text('external_message_id'),
    direction: text('direction').notNull(), // in | out
    sentBy: text('sent_by').notNull(), // customer | ai | agent
    status: text('status').notNull().default('received'), // received | pending | sent | failed
    text: text('text'),
    transcript: text('transcript'),
    attachments: jsonb('attachments'),
    raw: jsonb('raw'),
    configVersion: integer('config_version'),
    /** Token usage and model of an AI reply (cost control, per-tenant counters). */
    usage: jsonb('usage'),
    /** Idempotency key chosen by the dashboard for a human reply: a retry returns the same message. */
    clientKey: text('client_key'),
    /** Why an outbound message could not be sent (shown to the owner), e.g. the Instagram 24h window. */
    failReason: text('fail_reason'),
    /** Where a human reply was written: dashboard | channel_app (the owner's own Telegram app). Null otherwise. */
    via: text('via'),
    /** Who wrote a human reply from the dashboard (null for customer, AI and phone-app replies). */
    sentByUserId: uuid('sent_by_user_id').references(() => users.id),
    /** Their name at that moment, so the inbox stays right after a rename or removal. */
    sentByName: text('sent_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('messages_client_key_idx').on(t.tenantId, t.conversationId, t.clientKey),
    // Idempotency: a webhook retry can never create a duplicate.
    // Scoped by tenant too so one shop's ids cannot collide with another's.
    unique().on(t.tenantId, t.channel, t.externalMessageId),
    index('messages_conversation_idx').on(t.conversationId, t.seq.desc()),
  ],
);

export const agentConfigs = pgTable('agent_configs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: tenantId().unique(),
  businessName: text('business_name').notNull(),
  tone: text('tone'),
  languages: text('languages').array().notNull().default(['uz', 'ru']),
  rules: jsonb('rules'),
  handoffConditions: jsonb('handoff_conditions'),
  workingHours: jsonb('working_hours'),
  /** The owner's own script: how this shop talks and what to say. Lower priority than the platform rules. */
  script: text('script'),
  /** Things the AI must never say or promise (list of short strings). */
  forbidden: jsonb('forbidden').notNull().default([]),
  /** Give a chat back to the AI after this many quiet minutes in human mode. null = never. */
  autoReturnMinutes: integer('auto_return_minutes'),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
});

export const EMBEDDING_DIMENSIONS = 1024;

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    /** Optional shop code (article number). */
    sku: text('sku'),
    /** Identity for imports: the sku if there is one, else the normalised name. */
    importKey: text('import_key').notNull(),
    name: text('name').notNull(),
    category: text('category'),
    price: numeric('price', { precision: 14, scale: 2 }),
    sizes: jsonb('sizes'),
    ingredients: text('ingredients').array(),
    allergens: text('allergens').array(),
    tags: text('tags').array(),
    description: text('description'),
    images: text('images').array(),
    isAvailable: boolean('is_available').notNull().default(true),
    /** Hash of the text that gets embedded; the embed job re-embeds when it differs from embeddingHash. */
    contentHash: text('content_hash').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    embeddingHash: text('embedding_hash'),
    embeddingModel: text('embedding_model'),
    embeddedAt: timestamp('embedded_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('products_tenant_import_key_idx').on(t.tenantId, t.importKey),
    index('products_tenant_category_idx').on(t.tenantId, t.category),
    index('products_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

/** A catalog file that was uploaded and is waiting for the owner to check and confirm it. */
export const importBatches = pgTable(
  'import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id').references(() => users.id),
    filename: text('filename').notNull(),
    status: text('status').notNull().default('draft'), // draft | committed
    headers: jsonb('headers').notNull(),
    rows: jsonb('rows').notNull(), // string[][] exactly as read from the file
    mapping: jsonb('mapping').notNull(), // { field: column index | null }
    result: jsonb('result'),
    createdAt: createdAt(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
  },
  (t) => [index('import_batches_tenant_idx').on(t.tenantId, t.createdAt.desc())],
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Arrival order; the pagination cursor (timestamps lose microseconds in JS). */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    tenantId: tenantId(),
    conversationId: uuid('conversation_id').references(() => conversations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    productId: uuid('product_id').references(() => products.id),
    note: text('note'),
    status: text('status').notNull().default('new'), // new | contacted | won | lost
    createdAt: createdAt(),
  },
  (t) => [
    index('leads_tenant_created_idx').on(t.tenantId, t.createdAt.desc()),
    index('leads_conversation_idx').on(t.conversationId),
  ],
);

/** What customers ask for (pilot item 5). One row per product found by an AI search, or product_id NULL when nothing matched. */
export const productInterestEvents = pgTable(
  'product_interest_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    query: text('query').notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    matched: boolean('matched').notNull(),
    wasAvailable: boolean('was_available'),
    source: text('source').notNull().default('ai_search'),
    createdAt: createdAt(),
  },
  (t) => [
    index('pie_tenant_created_idx').on(t.tenantId, t.createdAt.desc()),
    index('pie_tenant_product_idx').on(t.tenantId, t.productId),
  ],
);

/**
 * Outbox of messages to the shop owner. A row is written in the same transaction as the
 * lead or handoff it is about, so the owner is told even if Redis or Telegram is down at that
 * moment: a sweeper re-queues rows that stay `pending`.
 */
export const ownerNotifications = pgTable(
  'owner_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    kind: text('kind').notNull(), // lead | handoff | test
    refId: text('ref_id').notNull(), // lead id, or "<conversation id>:<handoff time>"
    channel: text('channel'), // how it was actually delivered: telegram | call
    status: text('status').notNull().default('pending'), // pending | sent | failed
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('owner_notifications_ref_idx').on(t.tenantId, t.kind, t.refId),
    index('owner_notifications_tenant_idx').on(t.tenantId, t.createdAt.desc()),
    index('owner_notifications_pending_idx').on(t.status, t.createdAt),
  ],
);

/** A purchase. Only `done` orders count for customer value and RFM segments. */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id),
    leadId: uuid('lead_id').references(() => leads.id),
    /** Whole so'm. */
    amount: bigint('amount', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('done'), // new | done | cancelled
    orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    index('orders_contact_idx').on(t.contactId, t.orderedAt.desc()),
    // One order per lead: converting twice must not double a customer's revenue.
    uniqueIndex('orders_lead_idx').on(t.leadId),
  ],
);

/** A message the owner sends to a group of customers (a segment) through the bot. */
export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    text: text('text').notNull(),
    segment: text('segment').notNull(),
    status: text('status').notNull().default('draft'), // draft | sending | done | cancelled
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('campaigns_tenant_idx').on(t.tenantId, t.createdAt.desc())],
);

/** One recipient of a campaign: written when the campaign starts, so the audience is a snapshot. */
export const campaignDeliveries = pgTable(
  'campaign_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id),
    status: text('status').notNull().default('pending'), // pending | sent | failed | skipped
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [unique().on(t.campaignId, t.contactId), index('campaign_deliveries_status_idx').on(t.campaignId, t.status)],
);

/**
 * Facts about the shop itself that are not products: delivery, payment, hours, returns, address.
 * The AI reads them with the search_knowledge tool; one short entry per topic works best.
 */
export const knowledgeItems = pgTable(
  'knowledge_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('knowledge_items_tenant_idx').on(t.tenantId, t.updatedAt.desc())],
);

/**
 * Refresh tokens: opaque random secrets, stored only as a SHA-256 hash. Every use rotates the
 * token (old one revoked, new one in the same `family`). Presenting a revoked token means it
 * was copied: the whole family is revoked.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('refresh_tokens_hash_idx').on(t.tokenHash), index('refresh_tokens_family_idx').on(t.familyId)],
);

/** A one-time link that lets someone join a shop. Only the hash of the token is stored. */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    role: text('role').notNull(), // owner | operator
    tokenHash: text('token_hash').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    usedByUserId: uuid('used_by_user_id').references(() => users.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invitations_token_hash_idx').on(t.tokenHash), index('invitations_tenant_idx').on(t.tenantId, t.createdAt.desc())],
);

/** Every table that carries tenant_id; the RLS migration enables policies on these. */
export const TENANT_SCOPED_TABLES = [
  'memberships',
  'invitations',
  'channel_connections',
  'contacts',
  'conversations',
  'messages',
  'agent_configs',
  'products',
  'import_batches',
  'leads',
  'product_interest_events',
  'owner_notifications',
  'refresh_tokens',
  'knowledge_items',
  'orders',
  'campaigns',
  'campaign_deliveries',
] as const;

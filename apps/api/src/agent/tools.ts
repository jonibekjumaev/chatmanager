import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { contacts, conversations, leads, productInterestEvents, products } from '../db/schema';
import { EventsService, LeadDto } from '../events/events.service';
import { ProductSearchService } from '../catalog/search.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { normalizeUzPhone } from '../leads/phone';
import { toLeadDto } from '../leads/dto';
import { recordNotification } from '../notifications/outbox';
import type { LlmTool } from '../llm/llm.client';

export interface ToolContext {
  /** Both come from the conversation, never from model arguments (architecture doc guardrail). */
  tenantId: string;
  conversationId: string;
  /**
   * Playground: run the tools for real where it is harmless (search, product lookup) but
   * never write a lead or alert anyone. The model gets the same answers it would in a chat.
   */
  dryRun?: boolean;
}

export interface ToolOutcome {
  content: string;
  isError?: boolean;
}

/** Side effects the agent loop must know about. */
export interface ToolHooks {
  handoff(reason: string): Promise<void>;
  /** Queue the owner notification that was recorded together with a new lead. */
  notifyOwner(notificationId: string): Promise<void>;
}

const MAX_RESULTS = 5;

export const TOOL_DEFINITIONS: LlmTool[] = [
  {
    name: 'search_products',
    description:
      "Search this shop's product catalog. Use it for any question about what the shop sells, prices, availability, sizes or ingredients. For a general question such as \"what do you sell?\" call it with an empty query to list the catalog. Put ONLY the bare product word in query, in the customer's own word and singular if you can (\"diska\", \"balon\"), without question words like \"bormi\" and without guessing a category: do not fill category or max_price unless the customer asked for them. If it finds nothing, retry once with just the bare product word before telling the customer the shop does not have it. Returns at most 5 products. 'allergens: null' means unknown, NOT free of allergens.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the customer is looking for, e.g. "praga tort" or "red dress". Short keywords work best. Empty string = list the catalog.' },
        max_price: { type: 'number', description: 'Only products up to this price.' },
        category: { type: 'string', description: 'Only this category.' },
        exclude_allergens: { type: 'array', items: { type: 'string' }, description: 'Leave out products that contain any of these allergens.' },
      },
      required: [],
    },
  },
  {
    name: 'search_knowledge',
    description:
      "Look up facts about the shop itself that are not products: delivery, payment, opening hours, address, returns, custom-order rules. Use it for any such question before answering. Returns up to 3 entries written by the shop owner; if nothing matches, you do not know the answer.",
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The topic, e.g. "yetkazib berish" or "delivery price". Short keywords work best.' } },
      required: ['query'],
    },
  },
  {
    name: 'get_product',
    description: 'Get all details of one product by its id (from search_products).',
    inputSchema: {
      type: 'object',
      properties: { product_id: { type: 'string', description: 'The product id.' } },
      required: ['product_id'],
    },
  },
  {
    name: 'create_lead',
    description:
      'Save a buyer who wants to order. Call it only when the customer has given both their name and phone number. The phone is checked as an Uzbek number.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: "The customer's name." },
        phone: { type: 'string', description: "The customer's phone number, as they wrote it." },
        product_id: { type: 'string', description: 'Id of the product they want, if known.' },
        note: { type: 'string', description: 'Short order details: quantity, size, date, address.' },
      },
      required: ['name', 'phone'],
    },
  },
  {
    name: 'handoff_to_human',
    description:
      'Hand this conversation to the shop owner. The AI stops answering until a person returns it. Use it for complaints, custom orders, questions you cannot answer, or when the customer asks for a person.',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'One short sentence for the owner: why this needs a person.' } },
      required: ['reason'],
    },
  },
];

const SearchInput = z.object({
  query: z.string().max(200).default(''),
  max_price: z.number().nonnegative().optional(),
  category: z.string().max(100).optional(),
  exclude_allergens: z.array(z.string().max(50)).max(10).optional(),
});
const KnowledgeInput = z.object({ query: z.string().trim().min(1).max(200) });
const GetInput = z.object({ product_id: z.string().uuid() });
const LeadInput = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(1).max(40),
  product_id: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
});
const HandoffInput = z.object({ reason: z.string().trim().min(1).max(300) });

const ok = (data: unknown): ToolOutcome => ({ content: JSON.stringify(data) });
const fail = (message: string): ToolOutcome => ({ content: JSON.stringify({ error: message }), isError: true });

export { keywords } from '../catalog/search.service';

type ProductRow = typeof products.$inferSelect;
function productView(p: ProductRow, full: boolean) {
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    price: p.price,
    sizes: p.sizes,
    is_available: p.isAvailable,
    ingredients: p.ingredients,
    allergens: p.allergens, // null = not stated by the shop
    description: full ? p.description : (p.description ?? '').slice(0, 300) || null,
    ...(full ? { tags: p.tags, image_count: p.images?.length ?? 0 } : {}),
  };
}

export class ToolExecutor {
  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    private readonly ctx: ToolContext,
    private readonly hooks: ToolHooks,
    private readonly search: ProductSearchService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async run(name: string, input: unknown): Promise<ToolOutcome> {
    try {
      switch (name) {
        case 'search_products':
          return await this.searchProducts(input);
        case 'search_knowledge':
          return await this.searchKnowledge(input);
        case 'get_product':
          return await this.getProduct(input);
        case 'create_lead':
          return await this.createLead(input);
        case 'handoff_to_human':
          return await this.handoff(input);
        default:
          return fail(`unknown tool ${name}`);
      }
    } catch (err) {
      if (err instanceof z.ZodError) {
        return fail(`invalid arguments: ${err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      }
      // Do not leak internals to the model (or through it, to the customer).
      console.error(`tool ${name} failed`, err);
      return fail('the tool failed, try again or hand off to a human');
    }
  }

  private async searchProducts(raw: unknown): Promise<ToolOutcome> {
    const a = SearchInput.parse(raw);
    const rows = await this.search.search(this.ctx.tenantId, {
      query: a.query,
      maxPrice: a.max_price,
      category: a.category,
      excludeAllergens: a.exclude_allergens,
    }, MAX_RESULTS);
    await this.recordInterest(a.query, rows);
    if (rows.length === 0 && a.query.trim()) {
      // Nothing matched: show what the shop does sell, so the model can see a near miss
      // (wrong word, typo) instead of wrongly telling the customer the shop has no such thing.
      const all = await this.search.search(this.ctx.tenantId, { query: '' }, MAX_RESULTS);
      if (all.length > 0) {
        return ok({
          count: 0,
          products: [],
          note: `No product matches "${a.query}". The shop's catalog (maybe the customer meant one of these; if none fits, say the shop does not have it, do not claim it does):`,
          catalog_sample: all.map((p) => productView(p, false)),
        });
      }
    }
    return ok({ count: rows.length, products: rows.map((p) => productView(p, false)) });
  }

  /**
   * Demand analytics (pilot item 5). Must never break the answer to the customer: a failure is
   * logged and ignored. Not written in the playground (it would pollute the owner's real numbers).
   * An empty query ("what do you sell?") says nothing about demand and is skipped.
   */
  private async recordInterest(query: string, rows: ProductRow[]): Promise<void> {
    const q = query.trim();
    if (this.ctx.dryRun || !q) return;
    try {
      await this.dbs.withTenant(this.ctx.tenantId, async (tx) => {
        const [conv] = await tx
          .select({ contactId: conversations.contactId })
          .from(conversations)
          .where(eq(conversations.id, this.ctx.conversationId));
        if (!conv) return;
        const base = { tenantId: this.ctx.tenantId, conversationId: this.ctx.conversationId, contactId: conv.contactId, query: q.slice(0, 200) };
        const values =
          rows.length === 0
            ? [{ ...base, productId: null, matched: false, wasAvailable: null }]
            : rows.map((p) => ({ ...base, productId: p.id, matched: true, wasAvailable: p.isAvailable }));
        await tx.insert(productInterestEvents).values(values);
      });
    } catch (err) {
      console.error('product interest event failed', err);
    }
  }

  private async searchKnowledge(raw: unknown): Promise<ToolOutcome> {
    const a = KnowledgeInput.parse(raw);
    const items = await this.knowledge.search(this.ctx.tenantId, a.query);
    return ok({ count: items.length, entries: items.map((i) => ({ title: i.title, content: i.content })) });
  }

  private async getProduct(raw: unknown): Promise<ToolOutcome> {
    const a = GetInput.parse(raw);
    // RLS: a product id of another shop simply is not found.
    const [p] = await this.dbs.withTenant(this.ctx.tenantId, (tx) =>
      tx.select().from(products).where(eq(products.id, a.product_id)),
    );
    return p ? ok(productView(p, true)) : fail('product not found');
  }

  private async createLead(raw: unknown): Promise<ToolOutcome> {
    const a = LeadInput.parse(raw);
    const phone = normalizeUzPhone(a.phone);
    if (!phone) {
      return fail('invalid phone number: ask the customer for an Uzbek number like +998 90 123 45 67');
    }
    const { tenantId, conversationId } = this.ctx;

    if (this.ctx.dryRun) {
      if (a.product_id) {
        const [p] = await this.dbs.withTenant(tenantId, (tx) => tx.select({ id: products.id }).from(products).where(eq(products.id, a.product_id!)));
        if (!p) return fail('product not found');
      }
      return ok({ ok: true, lead_id: 'playground-no-lead-saved', already_saved: false });
    }

    const result = await this.dbs.withTenant(tenantId, async (tx) => {
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
      if (!conv) return { error: 'conversation not found' };

      let productId: string | null = null;
      if (a.product_id) {
        const [p] = await tx.select({ id: products.id }).from(products).where(eq(products.id, a.product_id));
        if (!p) return { error: 'product not found' };
        productId = p.id;
      }

      // The model may call this twice for one order: return the open lead instead of a duplicate.
      const [existing] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.conversationId, conversationId), eq(leads.phone, phone), eq(leads.status, 'new')));
      if (existing) return { lead: existing, created: false, notificationId: null, error: undefined };

      const [lead] = await tx
        .insert(leads)
        .values({ tenantId, conversationId, contactId: conv.contactId, name: a.name, phone, productId, note: a.note ?? null })
        .returning();
      await tx.update(contacts).set({ phone, name: a.name }).where(eq(contacts.id, conv.contactId));
      // Same transaction as the lead: if the lead exists, the owner WILL be told.
      const note = await recordNotification(tx, tenantId, 'lead', lead.id);
      return { lead, created: true, notificationId: note.id, error: undefined };
    });

    if (result.error !== undefined) return fail(result.error);
    if (result.created) {
      const dto: LeadDto = toLeadDto(result.lead);
      if (result.notificationId) await this.hooks.notifyOwner(result.notificationId);
      await this.events.publish(tenantId, { name: 'lead:new', data: { lead: dto } });
    }
    return ok({ ok: true, lead_id: result.lead.id, already_saved: !result.created });
  }

  private async handoff(raw: unknown): Promise<ToolOutcome> {
    const a = HandoffInput.parse(raw);
    await this.hooks.handoff(a.reason);
    return ok({ ok: true, note: 'The conversation is now with the shop owner. Tell the customer a person will reply soon.' });
  }
}

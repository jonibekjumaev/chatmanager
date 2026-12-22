import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { contacts, conversations, leads, products } from '../db/schema';
import { EventsService, LeadDto } from '../events/events.service';
import { normalizeUzPhone } from '../leads/phone';
import type { LlmTool } from '../llm/llm.client';

export interface ToolContext {
  /** Both come from the conversation, never from model arguments (architecture doc guardrail). */
  tenantId: string;
  conversationId: string;
}

export interface ToolOutcome {
  content: string;
  isError?: boolean;
}

/** Side effects the agent loop must know about. */
export interface ToolHooks {
  handoff(reason: string): Promise<void>;
}

const MAX_RESULTS = 5;

export const TOOL_DEFINITIONS: LlmTool[] = [
  {
    name: 'search_products',
    description:
      "Search this shop's product catalog. Use it for any question about what the shop sells, prices, availability, sizes or ingredients. Returns at most 5 products. 'allergens: null' means unknown, NOT free of allergens.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What the customer is looking for, e.g. "praga tort" or "red dress". Short keywords work best.' },
        max_price: { type: 'number', description: 'Only products up to this price.' },
        category: { type: 'string', description: 'Only this category.' },
        exclude_allergens: { type: 'array', items: { type: 'string' }, description: 'Leave out products that contain any of these allergens.' },
      },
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
  query: z.string().max(200),
  max_price: z.number().nonnegative().optional(),
  category: z.string().max(100).optional(),
  exclude_allergens: z.array(z.string().max(50)).max(10).optional(),
});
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

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Lowercase keywords of 2+ letters/digits; works for Latin and Cyrillic. */
export function keywords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 6);
}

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
  ) {}

  async run(name: string, input: unknown): Promise<ToolOutcome> {
    try {
      switch (name) {
        case 'search_products':
          return await this.searchProducts(input);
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
    const terms = keywords(a.query);
    const match = (t: string) => {
      const like = `%${escapeLike(t)}%`;
      return sql`(case when (${products.name} ilike ${like} or ${products.category} ilike ${like} or ${products.description} ilike ${like} or coalesce(array_to_string(${products.tags}, ' '), '') ilike ${like}) then 1 else 0 end)`;
    };
    const score = terms.length ? sql.join(terms.map(match), sql` + `) : sql`0`;

    const rows = await this.dbs.withTenant(this.ctx.tenantId, (tx) =>
      tx
        .select({ p: products, score: sql<number>`(${score})` })
        .from(products)
        .where(
          and(
            terms.length ? sql`(${score}) > 0` : undefined,
            a.max_price !== undefined ? sql`${products.price} <= ${a.max_price}` : undefined,
            a.category ? sql`${products.category} ilike ${escapeLike(a.category)}` : undefined,
            a.exclude_allergens?.length
              ? sql`not (lower(coalesce(${products.allergens}, '{}'::text[])::text)::text[] && ${toTextArray(a.exclude_allergens)})`
              : undefined,
          ),
        )
        .orderBy(sql`${products.isAvailable} desc`, sql`(${score}) desc`, products.name)
        .limit(MAX_RESULTS),
    );
    return ok({ count: rows.length, products: rows.map((r) => productView(r.p, false)) });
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
      if (existing) return { lead: existing, created: false, error: undefined };

      const [lead] = await tx
        .insert(leads)
        .values({ tenantId, conversationId, contactId: conv.contactId, name: a.name, phone, productId, note: a.note ?? null })
        .returning();
      await tx.update(contacts).set({ phone, name: a.name }).where(eq(contacts.id, conv.contactId));
      return { lead, created: true, error: undefined };
    });

    if (result.error !== undefined) return fail(result.error);
    if (result.created) {
      const l = result.lead;
      const dto: LeadDto = {
        id: l.id,
        conversationId: l.conversationId,
        name: l.name,
        phone: l.phone,
        productId: l.productId,
        note: l.note,
        status: l.status,
        createdAt: l.createdAt.toISOString(),
      };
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

/** Parameterised text[] literal for `&&`. */
function toTextArray(values: string[]) {
  return sql`array[${sql.join(values.map((v) => sql`${v.toLowerCase()}`), sql`, `)}]::text[]`;
}

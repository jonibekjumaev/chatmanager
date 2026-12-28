import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { EmbeddingClient } from '../src/catalog/embedding/embedding.client';

// Needs a migrated database WITH the pgvector extension (TEST_OWNER_URL, TEST_APP_URL).
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

const DIM = 1024;
/** Words of one meaning share one dimension, so "dessert" matches "tort" without sharing a letter. */
const CONCEPTS = [['tort', 'torti', 'dessert', 'keks', 'торт'], ['dress', "ko'ylak", 'kiyim', 'платье'], ['sharbat', 'juice', 'drink', 'сок']];
function vectorOf(text: string): number[] {
  const v = new Array(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}']+/gu) ?? []) {
    const c = CONCEPTS.findIndex((group) => group.includes(w));
    v[c >= 0 ? c : 100 + (w.length % 50)] += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}
class FakeEmbedder implements EmbeddingClient {
  calls: { texts: string[]; kind: string }[] = [];
  fail = false;
  onEmbed?: () => Promise<void>;
  constructor(public model = 'fake-1') {}
  async embed(texts: string[], kind: 'document' | 'query') {
    this.calls.push({ texts, kind });
    if (this.fail) throw new Error('provider down');
    await this.onEmbed?.();
    return texts.map(vectorOf);
  }
}

run('embeddings and semantic search', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let A: string;
  let B: string;
  let EmbeddingService: typeof import('../src/catalog/embedding/embedding.service').EmbeddingService;
  let ProductSearchService: typeof import('../src/catalog/search.service').ProductSearchService;
  let Embedder: FakeEmbedder;

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const add = async (tenant: string, name: string, extra: { description?: string; price?: number; available?: boolean; category?: string } = {}) =>
    (await q(
      `insert into products(tenant_id, name, import_key, content_hash, description, price, is_available, category)
       values ($1,$2,lower($2),md5($2 || coalesce($3,'')),$3,$4,$5,$6) returning id`,
      [tenant, name, extra.description ?? null, extra.price ?? 100, extra.available ?? true, extra.category ?? null],
    ))[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-1';
    process.env.JWT_SECRET = 'x'.repeat(40);
    ({ EmbeddingService } = await import('../src/catalog/embedding/embedding.service'));
    ({ ProductSearchService } = await import('../src/catalog/search.service'));
    const { DbService } = await import('../src/db/db.service');
    dbs = new DbService();
    owner = new Pool({ connectionString: ownerUrl });
  });
  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });
  beforeEach(async () => {
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    B = (await q(`insert into tenants(name, slug) values ('B','b') returning id`))[0].id;
    Embedder = new FakeEmbedder();
  });

  describe('keyword search without embeddings (Uzbek questions)', () => {
    const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();
    beforeEach(async () => {
      await add(A, 'balon', { price: 100000, category: 'moshing' });
      await add(A, 'diska', { price: 200000, category: 'moshing' });
    });

    it('finds a product inside a whole sentence and by Uzbek suffix', async () => {
      const s = new ProductSearchService(dbs, null);
      expect(names(await s.search(A, { query: 'Moshinamga balon kerak' }))).toEqual(['balon']);
      expect(names(await s.search(A, { query: 'Balonlar bormi?' }))).toEqual(['balon']);
      expect(names(await s.search(A, { query: 'DISKA' }))).toEqual(['diska']);
    });

    it('finds the product from the exact phrases that failed in Telegram', async () => {
      const s = new ProductSearchService(dbs, null);
      // "Moshinga" also loosely matches the category "moshing", but the product named in the sentence ranks first
      expect((await s.search(A, { query: 'Moshinga diska bormi ?' }))[0].name).toBe('diska');
      // what the model passed: a guessed category and a plural/suffixed word
      expect(names(await s.search(A, { query: 'mashina diskalari', category: 'mashina diskalari' }))).toEqual(['diska']);
      expect(names(await s.search(A, { query: 'diskalari' }))).toEqual(['diska']);
      expect(names(await s.search(A, { query: 'diskani narxi qancha' }))).toEqual(['diska']);
    });

    it('tolerates typos', async () => {
      const s = new ProductSearchService(dbs, null);
      expect(names(await s.search(A, { query: 'diskaa' }))).toEqual(['diska']);
      expect(names(await s.search(A, { query: 'balun' }))).toEqual(['balon']);
    });

    it('lists the catalog for a general question or an empty query', async () => {
      const s = new ProductSearchService(dbs, null);
      expect(names(await s.search(A, { query: 'Nima maxsulot sotiladi?' }))).toEqual(['balon', 'diska']);
      expect(names(await s.search(A, { query: '' }))).toEqual(['balon', 'diska']);
    });

    it('a wrong guessed category does not hide matching products', async () => {
      const s = new ProductSearchService(dbs, null);
      expect(names(await s.search(A, { query: 'balon', category: 'balonlar' }))).toEqual(['balon']);
      expect(names(await s.search(A, { query: '', category: 'mosh' }))).toEqual(['balon', 'diska']);
    });

    it('still returns nothing for a product the shop does not sell', async () => {
      expect(await new ProductSearchService(dbs, null).search(A, { query: 'iphone' })).toEqual([]);
    });
  });

  describe('EmbeddingService', () => {
    it('embeds new products once, then does nothing', async () => {
      await add(A, 'Praga tort'); await add(A, 'Olma sharbat');
      const svc = new EmbeddingService(dbs, Embedder);
      expect(await svc.embedStale(A)).toEqual({ embedded: 2 });
      expect(await svc.embedStale(A)).toEqual({ embedded: 0 });
      const rows = await q(`select embedding_model, embedding_hash = content_hash as fresh, embedded_at is not null as at from products`);
      expect(rows.every((r) => r.embedding_model === 'fake-1' && r.fresh && r.at)).toBe(true);
      expect(Embedder.calls[0].kind).toBe('document');
    });

    it('re-embeds only products whose text changed, not ones whose price changed', async () => {
      const a = await add(A, 'Praga tort', { description: 'shokolad' }); const b = await add(A, 'Medovik');
      const svc = new EmbeddingService(dbs, Embedder);
      await svc.embedStale(A);
      Embedder.calls = [];
      await owner.query(`update products set price = 999 where id = $1`, [a]); // content_hash untouched
      await owner.query(`update products set description = 'asal', content_hash = md5('new') where id = $1`, [b]);
      expect(await svc.embedStale(A)).toEqual({ embedded: 1 });
      expect(Embedder.calls[0].texts[0]).toContain('asal');
    });

    it('backfill: lists only shops that still have products without a current vector', async () => {
      await add(A, 'Praga tort'); await add(B, 'Medovik');
      const svc = new EmbeddingService(dbs, Embedder);
      expect((await svc.tenantsNeedingEmbeddings()).sort()).toEqual([A, B].sort());
      await svc.embedStale(A);
      expect(await svc.tenantsNeedingEmbeddings()).toEqual([B]);
      expect(await new EmbeddingService(dbs, new FakeEmbedder('fake-2')).tenantsNeedingEmbeddings().then((x) => x.length)).toBe(2);
      expect(await new EmbeddingService(dbs, null).tenantsNeedingEmbeddings()).toEqual([]);
    });

    it('re-embeds everything when the model changes', async () => {
      await add(A, 'Praga tort');
      await new EmbeddingService(dbs, Embedder).embedStale(A);
      expect(await new EmbeddingService(dbs, new FakeEmbedder('fake-2')).embedStale(A)).toEqual({ embedded: 1 });
      expect((await q(`select embedding_model from products`))[0].embedding_model).toBe('fake-2');
    });

    it('does not write a vector for a product that was edited while it was being embedded', async () => {
      const id = await add(A, 'Praga tort');
      Embedder.onEmbed = async () => void (await owner.query(`update products set content_hash = 'edited' where id = $1`, [id]));
      const r = await new EmbeddingService(dbs, Embedder).embedStale(A);
      expect(r.embedded).toBe(0);
      expect((await q(`select embedding is null as empty from products`))[0].empty).toBe(true);
    });

    it('only touches its own shop', async () => {
      await add(A, 'Praga tort'); await add(B, 'Boshqa tort');
      await new EmbeddingService(dbs, Embedder).embedStale(A);
      expect((await q(`select count(*)::int c from products where embedding is not null and tenant_id = $1`, [B]))[0].c).toBe(0);
    });

    it('does nothing without a provider', async () => {
      await add(A, 'x');
      expect(await new EmbeddingService(dbs, null).embedStale(A)).toEqual({ embedded: 0 });
    });

    it('lets the job fail (so the queue retries) when the provider is down', async () => {
      await add(A, 'x');
      Embedder.fail = true;
      await expect(new EmbeddingService(dbs, Embedder).embedStale(A)).rejects.toThrow('provider down');
    });
  });

  describe('ProductSearchService', () => {
    const names = (rows: { name: string }[]) => rows.map((r) => r.name);

    it('finds a product by meaning when no word matches', async () => {
      await add(A, 'Praga tort'); await add(A, 'Olma sharbat');
      await new EmbeddingService(dbs, Embedder).embedStale(A);
      const search = new ProductSearchService(dbs, Embedder);
      expect(names(await search.search(A, { query: 'dessert' }))).toEqual(['Praga tort']);
      expect(Embedder.calls.at(-1)).toEqual({ texts: ['dessert'], kind: 'query' });
    });

    it('without embeddings it is keyword-only and does not find by meaning', async () => {
      await add(A, 'Praga tort');
      const search = new ProductSearchService(dbs, null);
      expect(await search.search(A, { query: 'dessert' })).toEqual([]);
      expect(names(await search.search(A, { query: 'praga' }))).toEqual(['Praga tort']);
    });

    it('falls back to keywords when the provider fails', async () => {
      await add(A, 'Praga tort');
      Embedder.fail = true;
      expect(names(await new ProductSearchService(dbs, Embedder).search(A, { query: 'praga' }))).toEqual(['Praga tort']);
    });

    it('ignores unrelated products (too far) and vectors from another model', async () => {
      await add(A, 'Praga tort');
      await new EmbeddingService(dbs, Embedder).embedStale(A);
      expect(await new ProductSearchService(dbs, Embedder).search(A, { query: 'sharbat' })).toEqual([]);
      expect(await new ProductSearchService(dbs, new FakeEmbedder('fake-2')).search(A, { query: 'dessert' })).toEqual([]);
    });

    it('merges both lists, available products first, and respects filters', async () => {
      await add(A, 'Praga tort', { price: 250000, category: 'cake' });
      await add(A, 'Napoleon keks', { price: 90000, category: 'cake' }); // semantic only for "dessert"
      await add(A, 'Tort dessert', { available: false, price: 100000, category: 'cake' }); // keyword + semantic but unavailable
      await new EmbeddingService(dbs, Embedder).embedStale(A);
      const search = new ProductSearchService(dbs, Embedder);
      const all = names(await search.search(A, { query: 'dessert' }));
      expect(all).toHaveLength(3);
      expect(all.at(-1)).toBe('Tort dessert'); // unavailable last
      expect(names(await search.search(A, { query: 'dessert', maxPrice: 100000 }))).not.toContain('Praga tort');
    });

    it('never returns another shop\'s products', async () => {
      await add(B, 'Boshqa tort');
      await new EmbeddingService(dbs, Embedder).embedStale(B);
      expect(await new ProductSearchService(dbs, Embedder).search(A, { query: 'tort' })).toEqual([]);
    });

    it('does not embed a query that has no usable words', async () => {
      await add(A, 'Praga tort');
      await new ProductSearchService(dbs, Embedder).search(A, { query: '% _' });
      expect(Embedder.calls).toHaveLength(0);
    });
  });
});

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import ExcelJS from 'exceljs';
import IORedis from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = ownerUrl && appUrl && redisUrl ? describe : describe.skip;
const PASSWORD = 'correct horse battery';

const CSV = [
  'Nomi;Kategoriya;Narxi;Allergenlar;Mavjud;Tarkibi',
  "Praga tort;Tort;250 000 so'm;yong'oq, sut;ha;shokolad, qaymoq",
  'Napoleon;Tort;180000;;ha;',
  'Medovik;Tort;abc;;ha;',          // row 4: bad price
  'Praga tort;Tort;1;;ha;',         // row 5: duplicate of row 2
  'Qora non;Non;5 000;yo\'q;yo\'q;',
].join('\n');

run('catalog import and products API', () => {
  let app: INestApplication;
  let owner: Pool;
  let redis: IORedis;
  let embedQueue: Queue;
  let tokenA: string, agentA: string, tokenB: string;
  let A: string;

  const api = () => request(app.getHttpServer());
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (shop: string, user: string) =>
    (await api().post('/auth/login').send({ shop, login: user, password: PASSWORD })).body.accessToken as string;
  const upload = (token: string, content: string | Buffer, filename = 'katalog.csv') =>
    api().post('/products/import').set(as(token)).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), filename);
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl, REDIS_URL: redisUrl, TELEGRAM_WEBHOOK_SECRET: 'test-secret-1', JWT_SECRET: 'j'.repeat(48),
      EMBEDDINGS_ENABLED: 'true', VOYAGE_API_KEY: 'fake-key-never-called',
    });
    const { AppModule } = await import('../src/app.module');
    const { hashPassword } = await import('../src/auth/password');
    owner = new Pool({ connectionString: ownerUrl });
    redis = new IORedis(redisUrl!, { maxRetriesPerRequest: null });
    embedQueue = new Queue('embed-products', { connection: redis });
    await owner.query('truncate tenants cascade');
    const hash = await hashPassword(PASSWORD);
    for (const slug of ['shop-a', 'shop-b']) {
      const t = (await q(`insert into tenants(name, slug) values ($1,$1) returning id`, [slug]))[0].id;
      if (slug === 'shop-a') A = t;
      await owner.query(`insert into users(tenant_id, login, name, password_hash) values ($1,'owner','Owner',$2)`, [t, hash]);
      await owner.query(`insert into users(tenant_id, login, name, role, password_hash) values ($1,'staff','Staff','agent',$2)`, [t, hash]);
    }
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    await app.init();
    tokenA = await login('shop-a', 'owner');
    agentA = await login('shop-a', 'staff');
    tokenB = await login('shop-b', 'owner');
  });
  afterAll(async () => {
    await embedQueue?.obliterate({ force: true }).catch(() => undefined);
    await embedQueue?.close();
    redis?.disconnect();
    await app?.close();
    await owner?.end();
  });
  beforeEach(async () => {
    await owner.query('truncate leads, products, import_batches cascade');
    await embedQueue.obliterate({ force: true });
  });

  describe('preview', () => {
    it('reads the file, maps the columns and reports every problem with its row number', async () => {
      const r = await upload(tokenA, CSV);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        status: 'draft', totalRows: 5, validRows: 2 + 1, invalidRows: 2, willCreate: 3, willUpdate: 0, missingRequired: [],
        mapping: { name: 0, category: 1, price: 2, allergens: 3, available: 4, ingredients: 5 },
      });
      expect(r.body.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ row: 4, field: 'price' }),
        expect.objectContaining({ row: 5, message: expect.stringContaining('row 2') }),
      ]));
      expect(r.body.sample[0]).toMatchObject({ row: 2, name: 'Praga tort', price: '250000', allergens: ["yong'oq", 'sut'], ingredients: ['shokolad', 'qaymoq'] });
      expect(await q(`select 1 from products`)).toHaveLength(0); // nothing saved yet
    });

    it('accepts an .xlsx file', async () => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Katalog');
      ws.addRow(['Название', 'Цена', 'В наличии']);
      ws.addRow(['Платье', 150000, 'да']);
      const r = await upload(tokenA, Buffer.from(await wb.xlsx.writeBuffer()), 'katalog.xlsx');
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ validRows: 1, mapping: { name: 0, price: 1, available: 2 } });
    });

    it('lets the owner fix the mapping when the headers are not recognised', async () => {
      const r = await upload(tokenA, 'A,B\nTort,100\nNon,5');
      expect(r.body.missingRequired).toEqual(['name']);
      expect((await api().post(`/products/import/${r.body.id}/commit`).set(as(tokenA)).send({})).status).toBe(400);
      expect((await api().put(`/products/import/${r.body.id}/mapping`).set(as(tokenA)).send({ mapping: { name: 5 } })).status).toBe(400);
      expect((await api().put(`/products/import/${r.body.id}/mapping`).set(as(tokenA)).send({ mapping: { name: 0, price: 0 } })).status).toBe(400);
      const fixed = await api().put(`/products/import/${r.body.id}/mapping`).set(as(tokenA)).send({ mapping: { name: 0, price: 1 } });
      expect(fixed.body).toMatchObject({ missingRequired: [], validRows: 2 });
    });

    it.each([
      ['an empty file', Buffer.alloc(0), 400],
      ['an old .xls file', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), 400],
      ['a file with only a header', Buffer.from('Nomi,Narxi\n'), 400],
      ['a file over 5 MB', Buffer.alloc(5 * 1024 * 1024 + 10, 'a'), 413],
    ])('rejects %s', async (_n, content, status) => {
      expect((await upload(tokenA, content)).status).toBe(status);
    });

    it('rejects a request without a file', async () => {
      expect((await api().post('/products/import').set(as(tokenA))).status).toBe(400);
    });

    it('keeps only a harmless display name for the file', async () => {
      const r = await upload(tokenA, CSV, '../../etc/<script>pas swd.csv');
      expect(r.body.filename).toBe('_script_pas swd.csv');
    });
  });

  describe('commit', () => {
    it('refuses while rows have errors, then imports the valid ones when told to', async () => {
      const id = (await upload(tokenA, CSV)).body.id;
      const refused = await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({});
      expect(refused.status).toBe(400);
      expect(refused.body.message).toContain('2 rows have errors');

      const ok = await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({ skipInvalid: true });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ created: 3, updated: 0, unchanged: 0, skippedInvalid: 2, embeddingQueued: true });

      const rows = await q(`select name, price, allergens, is_available, import_key, content_hash from products order by name`);
      expect(rows.map((r) => r.name)).toEqual(['Napoleon', 'Praga tort', 'Qora non']);
      const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
      expect(byName['Praga tort']).toMatchObject({ price: '250000.00', allergens: ["yong'oq", 'sut'], import_key: 'praga tort' });
      expect(byName['Napoleon'].allergens).toBeNull(); // empty cell = unknown, not "none"
      expect(byName['Qora non']).toMatchObject({ allergens: [], is_available: false }); // "yo'q" = stated none
      expect(rows.every((r) => r.content_hash.length === 64)).toBe(true);
    });

    it('queues one embedding job for the shop', async () => {
      const id = (await upload(tokenA, 'Nomi\nTort')).body.id;
      await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({});
      const jobs = await embedQueue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs.map((j) => j.data)).toEqual([{ tenantId: A }]);
    });

    it('cannot be applied twice', async () => {
      const id = (await upload(tokenA, 'Nomi\nTort')).body.id;
      expect((await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({})).status).toBe(200);
      expect((await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({})).status).toBe(409);
      expect((await api().put(`/products/import/${id}/mapping`).set(as(tokenA)).send({ mapping: { name: 0 } })).status).toBe(409);
    });

    it('applying the same file again changes nothing; a changed price updates one product', async () => {
      const file = 'Nomi,Narxi\nTort,100\nNon,5';
      const first = (await upload(tokenA, file)).body.id;
      await api().post(`/products/import/${first}/commit`).set(as(tokenA)).send({});
      const before = await q(`select id, updated_at from products order by name`);

      const second = await upload(tokenA, file);
      expect(second.body).toMatchObject({ willCreate: 0, willUpdate: 2 });
      const r2 = await api().post(`/products/import/${second.body.id}/commit`).set(as(tokenA)).send({});
      expect(r2.body).toMatchObject({ created: 0, updated: 0, unchanged: 2, embeddingQueued: false });
      expect(await q(`select id, updated_at from products order by name`)).toEqual(before);

      const third = (await upload(tokenA, 'Nomi,Narxi\nTort,120\nNon,5')).body.id;
      const r3 = await api().post(`/products/import/${third}/commit`).set(as(tokenA)).send({});
      expect(r3.body).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
      expect((await q(`select price from products where name='Tort'`))[0].price).toBe('120.00');
    });

    it('can mark products that are missing from the file as unavailable', async () => {
      const a = (await upload(tokenA, 'Nomi\nTort\nNon\nSut')).body.id;
      await api().post(`/products/import/${a}/commit`).set(as(tokenA)).send({});
      const b = (await upload(tokenA, 'Nomi\nTort')).body.id;
      const r = await api().post(`/products/import/${b}/commit`).set(as(tokenA)).send({ missing: 'unavailable' });
      expect(r.body.markedUnavailable).toBe(2);
      expect((await q(`select name from products where is_available = false order by name`)).map((x) => x.name)).toEqual(['Non', 'Sut']);
    });

    it('is all or nothing: if a later chunk fails, nothing is imported and the batch stays a draft', async () => {
      // 501 rows = two chunks of 500. The database rejects the last product (test trigger).
      const rows = ['Nomi', ...Array.from({ length: 500 }, (_, i) => `Mahsulot ${i}`), 'BOOM'].join('\n');
      const id = (await upload(tokenA, rows)).body.id;
      await owner.query(`create function boom() returns trigger language plpgsql as $$ begin if new.name = 'BOOM' then raise exception 'boom'; end if; return new; end $$`);
      await owner.query(`create trigger boom before insert on products for each row execute function boom()`);
      try {
        expect((await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({})).status).toBe(500);
      } finally {
        await owner.query(`drop trigger boom on products`);
        await owner.query(`drop function boom()`);
      }
      expect(await q(`select 1 from products`)).toHaveLength(0);
      expect((await q(`select status from import_batches where id=$1`, [id]))[0].status).toBe('draft');
      // and the owner can simply try again
      expect((await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({})).body.created).toBe(501);
    });

    it('survives control characters in cells (a NUL byte would crash the insert)', async () => {
      const id = (await upload(tokenA, 'Nomi\nBad\u0000Name')).body.id;
      expect((await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({})).status).toBe(200);
      expect((await q(`select name from products`))[0].name).toBe('Bad Name');
    });
  });

  describe('permissions and isolation', () => {
    it('only the owner can import', async () => {
      expect((await upload(agentA, CSV)).status).toBe(403);
      expect((await api().post('/products/reindex').set(as(agentA))).status).toBe(403);
    });
    it('needs a login', async () => {
      expect((await api().post('/products/import').attach('file', Buffer.from(CSV), 'a.csv')).status).toBe(401);
    });
    it('another shop cannot see, remap or apply my import, and products stay separate', async () => {
      const id = (await upload(tokenA, 'Nomi\nTort')).body.id;
      expect((await api().get(`/products/import/${id}`).set(as(tokenB))).status).toBe(404);
      expect((await api().put(`/products/import/${id}/mapping`).set(as(tokenB)).send({ mapping: { name: 0 } })).status).toBe(404);
      expect((await api().post(`/products/import/${id}/commit`).set(as(tokenB)).send({})).status).toBe(404);
      await api().post(`/products/import/${id}/commit`).set(as(tokenA)).send({});
      expect((await api().get('/products').set(as(tokenB))).body.items).toEqual([]);
      // the same product name in another shop is a different product
      const idB = (await upload(tokenB, 'Nomi\nTort')).body.id;
      expect((await api().post(`/products/import/${idB}/commit`).set(as(tokenB)).send({})).body.created).toBe(1);
      expect(await q(`select 1 from products`)).toHaveLength(2);
    });
  });

  describe('products CRUD', () => {
    const create = (token: string, body: object) => api().post('/products').set(as(token)).send(body);

    it('creates a product with a normalised price and rejects a duplicate', async () => {
      const r = await create(tokenA, { name: 'Praga tort', price: '250 000 so\'m', allergens: ["Yong'oq"], category: 'Tort' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ name: 'Praga tort', price: '250000.00', allergens: ["yong'oq"], isAvailable: true, searchable: false });
      expect((await create(tokenA, { name: ' praga TORT ' })).status).toBe(409);
    });

    it('validates input', async () => {
      const bad = [{}, { name: '' }, { name: 'a', price: 'abc' }, { name: 'a', images: ['javascript:alert(1)'] }, { name: 'a', tenantId: 'x' }, { name: 'a', sizes: Array(31).fill('s') }];
      for (const body of bad) expect((await create(tokenA, body)).status, JSON.stringify(body)).toBe(400);
    });

    it('lists with keyset pagination, search and availability filter', async () => {
      for (const n of ['Anor', 'Banan', 'Behi', 'Olma', 'Nok']) await create(tokenA, { name: n, isAvailable: n !== 'Nok' });
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const r: request.Response = await api().get(`/products?limit=2${cursor ? `&cursor=${cursor}` : ''}`).set(as(tokenA));
        seen.push(...r.body.items.map((p: { name: string }) => p.name));
        cursor = r.body.nextCursor;
      } while (cursor);
      expect(seen).toEqual(['Anor', 'Banan', 'Behi', 'Nok', 'Olma']);
      expect((await api().get('/products?search=be').set(as(tokenA))).body.items.map((p: { name: string }) => p.name)).toEqual(['Behi']);
      expect((await api().get('/products?available=false').set(as(tokenA))).body.items.map((p: { name: string }) => p.name)).toEqual(['Nok']);
      expect((await api().get('/products?cursor=garbage').set(as(tokenA))).status).toBe(400);
    });

    it('updates only the sent fields; a rename changes the import identity and queues embedding, a price change does not', async () => {
      const id = (await create(tokenA, { name: 'Tort', price: 100, description: 'shokolad' })).body.id;
      await embedQueue.obliterate({ force: true });
      await api().patch(`/products/${id}`).set(as(tokenA)).send({ price: '120' });
      expect(await embedQueue.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(0);
      const hashBefore = (await q(`select content_hash from products where id=$1`, [id]))[0].content_hash;

      const r = await api().patch(`/products/${id}`).set(as(tokenA)).send({ name: 'Praga tort' });
      expect(r.body).toMatchObject({ name: 'Praga tort', price: '120.00', description: 'shokolad' });
      const row = (await q(`select import_key, content_hash from products where id=$1`, [id]))[0];
      expect(row.import_key).toBe('praga tort');
      expect(row.content_hash).not.toBe(hashBefore);
      expect(await embedQueue.getJobs(['waiting', 'delayed', 'active'])).toHaveLength(1);
    });

    it('staff may only switch availability', async () => {
      const id = (await create(tokenA, { name: 'Tort' })).body.id;
      expect((await api().patch(`/products/${id}`).set(as(agentA)).send({ isAvailable: false })).body.isAvailable).toBe(false);
      expect((await api().patch(`/products/${id}`).set(as(agentA)).send({ price: 1 })).status).toBe(403);
      expect((await create(agentA, { name: 'X' })).status).toBe(403);
      expect((await api().delete(`/products/${id}`).set(as(agentA))).status).toBe(403);
    });

    it('cannot read, change or delete another shop\'s product', async () => {
      const id = (await create(tokenA, { name: 'Tort' })).body.id;
      expect((await api().get(`/products/${id}`).set(as(tokenB))).status).toBe(404);
      expect((await api().patch(`/products/${id}`).set(as(tokenB)).send({ name: 'Hacked' })).status).toBe(404);
      expect((await api().delete(`/products/${id}`).set(as(tokenB))).status).toBe(404);
      expect((await q(`select name from products where id=$1`, [id]))[0].name).toBe('Tort');
    });

    it('deletes a product, but not one that a lead refers to', async () => {
      const id = (await create(tokenA, { name: 'Tort' })).body.id;
      const used = (await create(tokenA, { name: 'Non' })).body.id;
      await owner.query(`insert into leads(tenant_id, name, phone, product_id) values ($1,'Ali','+998901234567',$2)`, [A, used]);
      expect((await api().delete(`/products/${id}`).set(as(tokenA))).status).toBe(204);
      expect((await api().delete(`/products/${id}`).set(as(tokenA))).status).toBe(404);
      expect((await api().delete(`/products/${used}`).set(as(tokenA))).status).toBe(409);
    });
  });
});

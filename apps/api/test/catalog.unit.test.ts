import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/catalog/import.service';
import { autoMap, Mapping, normalizeRow, parseAvailability, parsePrice, validateMapping } from '../src/catalog/normalize';
import { parseTable } from '../src/catalog/parse';

describe('parsePrice', () => {
  it.each([
    ['250000', '250000'], ['250 000', '250000'], ['250 000', '250000'], ['250,000', '250000'], ['250.000', '250000'],
    ['250 000 so\'m', '250000'], ['250000 сум', '250000'], ['1,500', '1500'], ['12,5', '12.5'], ['12.50', '12.50'],
    ['1 500 000.50', '1500000.50'], ['1.500.000,50', '1500000.50'], ['0', '0'], ['007', '7'],
  ])('%s -> %s', (input, expected) => expect(parsePrice(input)).toBe(expected));

  it.each(['', 'abc', '-5', '12.345,6.7', '1e5', '999999999999', '12 so\'m so\'m 3'])('rejects %s', (input) =>
    expect(parsePrice(input)).toBeNull());
});

describe('parseAvailability', () => {
  it.each([['ha', true], ['Да', true], ['1', true], ['bor', true], ["yo'q", false], ["yo‘q", false], ['нет', false], ['tugagan', false]])(
    '%s', (v, expected) => expect(parseAvailability(v as string)).toBe(expected));
  it('returns null for nonsense', () => expect(parseAvailability('balki')).toBeNull());
});

describe('autoMap', () => {
  it('maps Uzbek, Russian and English headers', () => {
    expect(autoMap(['Nomi', 'Narxi', 'Kategoriya', 'Tarkibi', 'Allergenlar', 'Mavjud'])).toMatchObject({
      name: 0, price: 1, category: 2, ingredients: 3, allergens: 4, available: 5, sku: null,
    });
    expect(autoMap(['Артикул', 'Название', 'Цена', 'Состав', 'В наличии'])).toMatchObject({ sku: 0, name: 1, price: 2, ingredients: 3, available: 4 });
    expect(autoMap(['Product', 'Price', 'Description'])).toMatchObject({ name: 0, price: 1, description: 2 });
  });
  it('uses each column once and ignores unknown ones', () => {
    const m = autoMap(['x', 'name', 'name']);
    expect(m.name).toBe(1);
    expect(Object.values(m).filter((v) => v === 2)).toHaveLength(0);
  });
});

describe('validateMapping', () => {
  it('accepts valid and rejects out-of-range, non-integer or repeated columns', () => {
    expect(validateMapping({ name: 0, price: 1 }, 3)).toMatchObject({ name: 0, price: 1, sku: null });
    expect(validateMapping({ name: 5 }, 3)).toBeNull();
    expect(validateMapping({ name: 1.5 }, 3)).toBeNull();
    expect(validateMapping({ name: 1, price: 1 }, 3)).toBeNull();
    expect(validateMapping('x', 3)).toBeNull();
  });
});

const map = (over: Partial<Mapping> = {}): Mapping => ({
  name: 0, sku: null, category: 1, price: 2, description: null, sizes: null, ingredients: null, allergens: null, tags: null, images: null, available: null, ...over,
});

describe('normalizeRow', () => {
  it('normalises a good row', () => {
    const r = normalizeRow(['  Praga   tort ', 'Tort', '250 000 so\'m'], map(), 2);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.product).toMatchObject({ name: 'Praga tort', category: 'Tort', price: '250000', isAvailable: true, importKey: 'praga tort', allergens: null });
  });

  it('allergens: empty = unknown (null), "none" = stated none ([]), list = lowercased', () => {
    const m = map({ allergens: 3 });
    const a = (cell: string) => { const r = normalizeRow(['A', 'c', '1', cell], m, 2); return r.ok ? r.product.allergens : 'ERR'; };
    expect(a('')).toBeNull();
    expect(a("yo'q")).toEqual([]);
    expect(a('Yong\'oq; Sut, GLYUTEN')).toEqual(["yong'oq", 'sut', 'glyuten']);
  });

  it('uses the code as identity when there is one', () => {
    const r = normalizeRow(['A', 'c', '1', 'AB-1'], map({ sku: 3 }), 2);
    expect(r.ok && r.product.importKey).toBe('sku:ab-1');
  });

  it.each([
    [['', 'c', '1'], 'name'],
    [['A', 'c', 'abc'], 'price'],
    [['A'.repeat(201), 'c', '1'], 'name'],
  ])('reports errors on %j', (cells, field) => {
    const r = normalizeRow(cells, map(), 7);
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toMatchObject({ row: 7, field, severity: 'error' });
  });

  it('warns (not errors) about a missing price', () => {
    const r = normalizeRow(['A', 'c', ''], map(), 3);
    expect(r.ok).toBe(true);
    expect(r.issues[0]).toMatchObject({ severity: 'warning', field: 'price' });
  });

  it('rejects non-http image links (no javascript: or data: urls)', () => {
    const m = map({ images: 3 });
    expect(normalizeRow(['A', 'c', '1', 'javascript:alert(1)'], m, 2).ok).toBe(false);
    expect(normalizeRow(['A', 'c', '1', 'https://x.uz/a.jpg, http://x.uz/b.jpg'], m, 2).ok).toBe(true);
  });

  it('replaces control characters (a NUL byte would crash the database insert)', () => {
    const r = normalizeRow(['Bad\u0000Name\u0007', 'c', '1'], map(), 2);
    expect(r.ok && r.product.name).toBe('Bad Name');
  });

  it('keeps text that looks like a spreadsheet formula as plain text', () => {
    const r = normalizeRow(['=SUM(A1)', 'c', '1'], map(), 2);
    expect(r.ok && r.product.name).toBe('=SUM(A1)');
  });

  it('gives the same hash for the same text and a different one when the text changes', () => {
    const h = (name: string) => { const r = normalizeRow([name, 'c', '1'], map(), 2); return r.ok ? r.product.contentHash : ''; };
    expect(h('A')).toBe(h('A'));
    expect(h('A')).not.toBe(h('B'));
    // price is not part of the embedded text
    const p1 = normalizeRow(['A', 'c', '1'], map(), 2), p2 = normalizeRow(['A', 'c', '999'], map(), 2);
    expect(p1.ok && p2.ok && p1.product.contentHash === p2.product.contentHash).toBe(true);
  });
});

describe('evaluate', () => {
  it('flags duplicates inside the file and keeps the first', () => {
    const ev = evaluate([{ n: 2, c: ['Praga', 'c', '1'] }, { n: 3, c: ['praga ', 'c', '2'] }, { n: 4, c: ['Other', 'c', '3'] }], map());
    expect(ev.valid.map((v) => v.n)).toEqual([2, 4]);
    expect(ev.invalidRows).toBe(1);
    expect(ev.issues.find((i) => i.row === 3)?.message).toContain('row 2');
  });
});

describe('parseTable (CSV)', () => {
  const csv = (s: string | Buffer) => parseTable(Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8'));

  it('detects the delimiter (comma, semicolon, tab)', async () => {
    for (const d of [',', ';', '\t']) {
      const t = await csv(`Nomi${d}Narxi\nTort${d}100\nNon${d}5`);
      expect(t.headers).toEqual(['Nomi', 'Narxi']);
      expect(t.rows).toEqual([['Tort', '100'], ['Non', '5']]);
    }
  });

  it('handles a BOM, quotes, embedded delimiters and keeps real row numbers', async () => {
    const t = await csv('\uFEFFNomi;Tavsif\n\n"Tort; katta";"ikki\nqator"\n\nNon;oddiy\n');
    expect(t.headers).toEqual(['Nomi', 'Tavsif']);
    expect(t.rows[0]).toEqual(['Tort; katta', 'ikki\nqator']);
    expect(t.rowNumbers[1]).toBeGreaterThan(t.rowNumbers[0]);
  });

  it('falls back to windows-1251 for Cyrillic files saved by old Excel', async () => {
    // "Название;Цена\nТорт;100" in windows-1251
    const bytes = Buffer.from([0xcd,0xe0,0xe7,0xe2,0xe0,0xed,0xe8,0xe5,0x3b,0xd6,0xe5,0xed,0xe0,0x0a,0xd2,0xee,0xf0,0xf2,0x3b,0x31,0x30,0x30]);
    const t = await csv(bytes);
    expect(t.headers).toEqual(['Название', 'Цена']);
    expect(t.rows).toEqual([['Торт', '100']]);
  });

  it('pads short rows and names empty headers', async () => {
    const t = await csv('A,,C\n1\n');
    expect(t.headers).toEqual(['A', 'Column 2', 'C']);
    expect(t.rows).toEqual([['1', '', '']]);
  });

  it.each([['', 'empty'], ['Nomi,Narxi\n', 'no products'], [',,\n,,\n', 'no data']])('rejects %j', async (content) => {
    await expect(csv(content)).rejects.toThrow();
  });

  it('rejects an old .xls file with a helpful message', async () => {
    await expect(csv(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))).rejects.toThrow(/xlsx or CSV/);
  });

  it('rejects too many rows and columns', async () => {
    await expect(csv('A\n' + 'x\n'.repeat(5001))).rejects.toThrow(/5000 rows/);
    await expect(csv(Array.from({ length: 31 }, (_, i) => `c${i}`).join(',') + '\n' + Array(31).fill('v').join(','))).rejects.toThrow(/30 columns/);
  });
});

describe('parseTable (XLSX)', () => {
  async function xlsx(build: (ws: ExcelJS.Worksheet, wb: ExcelJS.Workbook) => void) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Katalog');
    build(ws, wb);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('reads numbers, rich text, formulas, hyperlinks and dates as text; keeps sheet row numbers', async () => {
    const buf = await xlsx((ws) => {
      ws.addRow(['Nomi', 'Narxi', 'Tavsif', 'Rasm', 'Sana']);
      ws.addRow(['Praga', 250000, { richText: [{ text: 'Shokoladli ' }, { text: 'tort' }] }, { text: 'rasm', hyperlink: 'https://x.uz/a.jpg' }, new Date('2026-01-02T00:00:00Z')]);
      ws.getRow(5).values = ['Napoleon', { formula: 'A1*2', result: 180000 }];
    });
    const t = await parseTable(buf);
    expect(t.headers.slice(0, 2)).toEqual(['Nomi', 'Narxi']);
    expect(t.rows[0]).toEqual(['Praga', '250000', 'Shokoladli tort', 'rasm', '2026-01-02']);
    expect(t.rows[1].slice(0, 2)).toEqual(['Napoleon', '180000']);
    expect(t.rowNumbers).toEqual([2, 5]);
  });

  it('skips hidden sheets and uses the first visible one with data', async () => {
    const buf = await xlsx((_ws, wb) => {
      _ws.state = 'hidden';
      _ws.addRow(['secret']); _ws.addRow(['x']);
      const ws2 = wb.addWorksheet('Real');
      ws2.addRow(['Nomi']); ws2.addRow(['Tort']);
    });
    expect((await parseTable(buf)).rows).toEqual([['Tort']]);
  });

  it('rejects a corrupt zip that is not a spreadsheet', async () => {
    await expect(parseTable(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]))).rejects.toThrow(/valid \.xlsx/);
  });
});

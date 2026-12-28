import { createHash } from 'node:crypto';

export const PRODUCT_FIELDS = [
  'name', 'sku', 'category', 'price', 'description', 'sizes', 'ingredients', 'allergens', 'tags', 'images', 'available',
] as const;
export type ProductField = (typeof PRODUCT_FIELDS)[number];
export const REQUIRED_FIELDS: ProductField[] = ['name'];
/** { field: column index in the file, or null when the column is not used } */
export type Mapping = Record<ProductField, number | null>;

export const LIMITS = { name: 200, sku: 64, category: 100, description: 2000, listItems: 30, listItemLength: 100, url: 500 };

export interface NormalizedProduct {
  importKey: string;
  sku: string | null;
  name: string;
  category: string | null;
  /** Decimal string, never a float. */
  price: string | null;
  description: string | null;
  sizes: string[] | null;
  ingredients: string[] | null;
  /** null = the file says nothing (unknown); [] = the shop states there are none. */
  allergens: string[] | null;
  tags: string[] | null;
  images: string[] | null;
  isAvailable: boolean;
  contentHash: string;
}

export interface RowIssue {
  /** Row number as the owner sees it in Excel (the header is row 1). */
  row: number;
  field?: ProductField;
  severity: 'error' | 'warning';
  message: string;
}

/** Unify the many apostrophes used in Uzbek (o', g', ʻ, ’, ‘, `, ´). */
const normApostrophes = (s: string) => s.replace(/[ʻʼ’‘`´ʹ′]/g, "'");
/** Control characters (a NUL byte makes PostgreSQL reject the whole row) and odd spaces become plain spaces. */
const clean = (s: string) =>
  normApostrophes(s).replace(/[\u0000-\u001f\u007f\u00a0\u2007\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- price ----------
const CUR = "(?:so'?m|som|sum|сумов|сум|сўм|uzs)\\.?";
/** One optional currency word before or after the number (JS \\b does not work for Cyrillic, so it is spelled out). */
const PRICE_SHAPE = new RegExp(`^(?:${CUR}\\s*)?([\\d\\s.,]+?)(?:\\s*${CUR})?$`, 'iu');

/**
 * "250 000", "250,000", "250.000", "250000 so'm", "12,5", "1 500 000.50".
 * A single separator followed by exactly 3 digits is a thousands separator
 * ("1,500" = 1500, the usual case for so'm); otherwise it is a decimal ("12,5").
 */
export function parsePrice(raw: string): string | null {
  const shape = PRICE_SHAPE.exec(clean(raw));
  if (!shape) return null;
  let s = shape[1].replace(/\s+/g, '');
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = Math.max(lastDot, lastComma);
    const thousandsChar = lastDot > lastComma ? ',' : '.';
    s = s.slice(0, dec).split(thousandsChar).join('') + '.' + s.slice(dec + 1);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    const thousands = parts.length > 2 || (parts[1].length === 3 && parts[0] !== '0' && parts[0] !== '');
    s = thousands ? parts.join('') : parts.join('.');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  if (Number(s) > 99_999_999_999.99) return null;
  return s.replace(/^0+(?=\d)/, '');
}

// ---------- booleans ----------
const TRUE = new Set(['1', 'true', 'yes', 'y', '+', 'ha', 'bor', 'mavjud', 'mavjud ha', 'есть', 'да', 'в наличии', 'available']);
const FALSE = new Set(['0', 'false', 'no', 'n', '-', "yo'q", 'yoq', 'mavjud emas', 'tugagan', 'нет', 'нет в наличии', 'нету', 'unavailable']);
export function parseAvailability(raw: string): boolean | null {
  const v = clean(raw).toLowerCase();
  if (TRUE.has(v)) return true;
  if (FALSE.has(v)) return false;
  return null;
}

// ---------- lists ----------
const NONE = new Set(['-', '—', 'yo\'q', 'yoq', 'none', 'no', 'нет', 'нету', 'yo\'q.', 'mavjud emas']);
function splitList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;|\n]/)) {
    const v = clean(part);
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
}

// ---------- identity & hashing ----------
export const keyFromName = (name: string) => clean(name).toLowerCase();
export const keyFor = (sku: string | null, name: string) => (sku ? `sku:${sku.toLowerCase()}` : keyFromName(name));

/** Text that describes the product for semantic search. Prices and availability are left out on purpose: they change often and must come from the database. */
export function embeddingText(p: { name: string; category: string | null; description: string | null; ingredients: string[] | null; tags: string[] | null }): string {
  return [p.name, p.category, p.tags?.join(', '), p.ingredients?.length ? `ingredients: ${p.ingredients.join(', ')}` : null, p.description]
    .filter(Boolean)
    .join('\n');
}
export const contentHashOf = (p: Parameters<typeof embeddingText>[0]) =>
  createHash('sha256').update(embeddingText(p)).digest('hex');

// ---------- one row ----------
export type RowResult =
  | { ok: true; product: NormalizedProduct; issues: RowIssue[] }
  | { ok: false; issues: RowIssue[] };

export function normalizeRow(cells: string[], mapping: Mapping, row: number): RowResult {
  const issues: RowIssue[] = [];
  const err = (field: ProductField, message: string) => issues.push({ row, field, severity: 'error', message });
  const warn = (field: ProductField, message: string) => issues.push({ row, field, severity: 'warning', message });
  const cell = (f: ProductField) => {
    const i = mapping[f];
    return i === null || i === undefined ? '' : clean(cells[i] ?? '');
  };

  const name = cell('name');
  if (!name) err('name', 'Name is empty');
  else if (name.length > LIMITS.name) err('name', `Name is longer than ${LIMITS.name} characters`);

  const sku = cell('sku') || null;
  if (sku && sku.length > LIMITS.sku) err('sku', `Code is longer than ${LIMITS.sku} characters`);

  const category = cell('category') || null;
  if (category && category.length > LIMITS.category) err('category', `Category is longer than ${LIMITS.category} characters`);

  const description = cell('description') || null;
  if (description && description.length > LIMITS.description) err('description', `Description is longer than ${LIMITS.description} characters`);

  let price: string | null = null;
  const priceRaw = cell('price');
  if (priceRaw) {
    price = parsePrice(priceRaw);
    if (price === null) err('price', `"${priceRaw.slice(0, 40)}" is not a valid price`);
    else if (Number(price) === 0) warn('price', 'Price is 0');
  } else if (mapping.price !== null) {
    warn('price', 'No price: the assistant will not be able to quote it and will hand such questions to you');
  }

  const list = (f: ProductField, lower: boolean): string[] | null => {
    const raw = cell(f);
    if (!raw) return null;
    let items = splitList(raw);
    if (lower) items = items.map((v) => v.toLowerCase());
    if (items.length > LIMITS.listItems) {
      err(f, `More than ${LIMITS.listItems} items`);
      return null;
    }
    if (items.some((v) => v.length > LIMITS.listItemLength)) {
      err(f, `An item is longer than ${LIMITS.listItemLength} characters`);
      return null;
    }
    return items;
  };

  const sizes = list('sizes', false);
  const ingredients = list('ingredients', true);
  const tags = list('tags', true);

  // Allergens: an empty cell means "not stated" (null). Only an explicit "none" means "stated: none" ([]).
  let allergens: string[] | null = null;
  const allergenRaw = cell('allergens');
  if (allergenRaw) {
    allergens = NONE.has(allergenRaw.toLowerCase()) ? [] : list('allergens', true);
  }

  let images = list('images', false);
  if (images) {
    const bad = images.find((u) => !/^https?:\/\/\S+$/i.test(u) || u.length > LIMITS.url);
    if (bad) {
      err('images', `"${bad.slice(0, 40)}" is not an http(s) link`);
      images = null;
    }
  }

  let isAvailable = true;
  const avRaw = cell('available');
  if (avRaw) {
    const v = parseAvailability(avRaw);
    if (v === null) err('available', `"${avRaw.slice(0, 30)}" is not yes/no (use ha/yo'q, да/нет, 1/0)`);
    else isAvailable = v;
  }

  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues };
  const base = { name, category, description, ingredients, tags };
  return {
    ok: true,
    issues,
    product: {
      importKey: keyFor(sku, name),
      sku, name, category, price, description, sizes, ingredients, allergens, tags, images, isAvailable,
      contentHash: contentHashOf(base),
    },
  };
}

// ---------- column mapping ----------
const SYNONYMS: Record<ProductField, string[]> = {
  name: ['name', 'nomi', 'nom', 'mahsulot', 'mahsulot nomi', 'tovar', 'tovar nomi', 'название', 'наименование', 'товар', 'продукт', 'product', 'title'],
  sku: ['sku', 'kod', 'artikul', 'артикул', 'код', 'code', 'id', 'article'],
  category: ['category', 'kategoriya', 'tur', 'turi', 'категория', 'тип', 'группа', 'guruh', 'bolim'],
  price: ['price', 'narx', 'narxi', 'цена', 'стоимость', 'summa', 'сумма', 'cost'],
  description: ['description', 'tavsif', 'izoh', 'описание', 'tarif', 'comment'],
  sizes: ['sizes', 'size', 'olcham', 'olchamlar', 'razmer', 'размер', 'размеры', 'hajm', 'вес', 'weight'],
  ingredients: ['ingredients', 'ingredient', 'tarkib', 'tarkibi', 'состав'],
  allergens: ['allergens', 'allergen', 'allergenlar', 'аллергены', 'аллерген'],
  tags: ['tags', 'tag', 'teglar', 'теги', 'kalit sozlar'],
  images: ['images', 'image', 'rasm', 'rasmlar', 'фото', 'изображение', 'картинка', 'photo', 'photos', 'url'],
  available: ['available', 'availability', 'mavjud', 'mavjudligi', 'bor', 'наличие', 'в наличии', 'in stock', 'stock'],
};

const headerKey = (h: string) =>
  clean(h).toLowerCase().replace(/'/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Guess which column is which from the header names (Uzbek, Russian, English). */
export function autoMap(headers: string[]): Mapping {
  const mapping = Object.fromEntries(PRODUCT_FIELDS.map((f) => [f, null])) as Mapping;
  const used = new Set<number>();
  const keys = headers.map(headerKey);
  for (const field of PRODUCT_FIELDS) {
    const idx = keys.findIndex((k, i) => !used.has(i) && SYNONYMS[field].includes(k));
    if (idx >= 0) {
      mapping[field] = idx;
      used.add(idx);
    }
  }
  return mapping;
}

/** Check a mapping sent by a client against the file's column count. */
export function validateMapping(m: unknown, columnCount: number): Mapping | null {
  if (typeof m !== 'object' || m === null) return null;
  const out = Object.fromEntries(PRODUCT_FIELDS.map((f) => [f, null])) as Mapping;
  const used = new Set<number>();
  for (const f of PRODUCT_FIELDS) {
    const v = (m as Record<string, unknown>)[f];
    if (v === null || v === undefined) continue;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= columnCount || used.has(v)) return null;
    used.add(v);
    out[f] = v;
  }
  return out;
}

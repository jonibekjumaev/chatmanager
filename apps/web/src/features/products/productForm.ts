import type { Product, ProductInput } from '@/lib/types';

/** How the shop describes allergens. "unknown" must stay distinct from "none". */
export type AllergenMode = 'unknown' | 'none' | 'list';

export interface FormState {
  name: string;
  sku: string;
  category: string;
  price: string;
  description: string;
  sizes: string;
  ingredients: string;
  allergenMode: AllergenMode;
  allergens: string;
  tags: string;
  images: string;
  isAvailable: boolean;
}

export const splitList = (s: string): string[] =>
  [...new Set(s.split(/[,\n;]/).map((x) => x.trim()).filter(Boolean))];

export function toForm(p?: Product): FormState {
  return {
    name: p?.name ?? '',
    sku: p?.sku ?? '',
    category: p?.category ?? '',
    price: p?.price ?? '',
    description: p?.description ?? '',
    sizes: (p?.sizes ?? []).join(', '),
    ingredients: (p?.ingredients ?? []).join(', '),
    allergenMode: p?.allergens == null ? 'unknown' : p.allergens.length === 0 ? 'none' : 'list',
    allergens: (p?.allergens ?? []).join(', '),
    tags: (p?.tags ?? []).join(', '),
    images: (p?.images ?? []).join('\n'),
    isAvailable: p?.isAvailable ?? true,
  };
}

export type FormErrors = Partial<Record<keyof FormState, string>>;

export function validate(f: FormState): FormErrors {
  const e: FormErrors = {};
  if (!f.name.trim()) e.name = 'Nomini kiriting';
  if (f.name.trim().length > 200) e.name = 'Nomi 200 belgidan oshmasin';
  if (f.price.trim() && !/\d/.test(f.price)) e.price = 'Narx raqam bo‘lishi kerak';
  if (f.allergenMode === 'list' && splitList(f.allergens).length === 0) e.allergens = 'Allergenlarni yozing yoki "yo‘q" / "noma’lum" ni tanlang';
  const bad = splitList(f.images).find((u) => !/^https?:\/\/\S+$/i.test(u));
  if (bad) e.images = `Havola http:// yoki https:// bilan boshlanishi kerak: ${bad.slice(0, 40)}`;
  return e;
}

/** Empty text becomes null (not ""), so the API stores "not set" rather than an empty string. */
export function toInput(f: FormState): ProductInput {
  const opt = (s: string) => s.trim() || null;
  const list = (s: string) => {
    const l = splitList(s);
    return l.length ? l : null;
  };
  return {
    name: f.name.trim(),
    sku: opt(f.sku),
    category: opt(f.category),
    price: opt(f.price),
    description: opt(f.description),
    sizes: list(f.sizes),
    ingredients: list(f.ingredients),
    allergens: f.allergenMode === 'unknown' ? null : f.allergenMode === 'none' ? [] : splitList(f.allergens),
    tags: list(f.tags),
    images: list(f.images),
    isAvailable: f.isAvailable,
  };
}

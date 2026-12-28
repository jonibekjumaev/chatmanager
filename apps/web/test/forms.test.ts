import { describe, expect, it } from 'vitest';
import { splitList, toForm, toInput, validate } from '@/features/products/productForm';
import { emptyConfig, fromServer, isDirty, normalize, validate as validateConfig } from '@/features/agent/agentConfig';
import type { Product } from '@/lib/types';

const product = (o: Partial<Product> = {}): Product => ({
  id: 'p1', sku: null, name: 'Napoleon', category: null, price: '150000.00', description: null, sizes: null,
  ingredients: null, allergens: null, tags: null, images: null, isAvailable: true, searchable: true, updatedAt: '', ...o,
});

describe('product form', () => {
  it('splits lists on commas, semicolons and new lines, trimming and removing duplicates', () => {
    expect(splitList(' a, b;c\n d ,, a')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitList('   ')).toEqual([]);
  });

  it('allergens keep three distinct meanings: unknown (null), none ([]), listed', () => {
    expect(toForm(product({ allergens: null })).allergenMode).toBe('unknown');
    expect(toForm(product({ allergens: [] })).allergenMode).toBe('none');
    expect(toForm(product({ allergens: ['sut'] })).allergenMode).toBe('list');
    const f = toForm(product());
    expect(toInput({ ...f, allergenMode: 'unknown' }).allergens).toBeNull();
    expect(toInput({ ...f, allergenMode: 'none' }).allergens).toEqual([]);
    expect(toInput({ ...f, allergenMode: 'list', allergens: 'sut, yong‘oq' }).allergens).toEqual(['sut', 'yong‘oq']);
  });

  it('round-trips a product without changing it', () => {
    const p = product({ sku: 'T-1', category: 'Tort', sizes: ['1 kg'], ingredients: ['un'], allergens: ['sut'], tags: ['yangi'], images: ['https://x.uz/a.jpg'], description: 'Mazali' });
    expect(toInput(toForm(p))).toMatchObject({ name: 'Napoleon', sku: 'T-1', category: 'Tort', price: '150000.00', sizes: ['1 kg'], allergens: ['sut'], images: ['https://x.uz/a.jpg'], isAvailable: true });
  });

  it('empty text becomes null, never an empty string', () => {
    const i = toInput({ ...toForm(), name: ' Tort ', sku: '  ', price: '', sizes: '', tags: '' });
    expect(i).toMatchObject({ name: 'Tort', sku: null, price: null, sizes: null, tags: null });
  });

  it('validates the name, the price, the allergen list and image links', () => {
    expect(validate(toForm())).toHaveProperty('name');
    expect(validate({ ...toForm(), name: 'x', price: 'abc' })).toHaveProperty('price');
    expect(validate({ ...toForm(), name: 'x', allergenMode: 'list', allergens: ' ' })).toHaveProperty('allergens');
    expect(validate({ ...toForm(), name: 'x', images: 'javascript:alert(1)' })).toHaveProperty('images');
    expect(validate({ ...toForm(), name: 'x', price: '12 000', images: 'https://a.uz/1.png\nhttp://b.uz/2.png' })).toEqual({});
  });
});

describe('agent config', () => {
  const saved = { ...emptyConfig(), businessName: 'Termiz Tort', rules: ['A'], version: 3 };

  it('maps the server config to the form without the version', () => {
    expect(fromServer(saved)).not.toHaveProperty('version');
    expect(fromServer(null)).toEqual(emptyConfig());
    // a provisioned row has null jsonb columns
    const bare = fromServer({ ...saved, rules: null, handoffConditions: null } as never);
    expect(bare.rules).toEqual([]);
    expect(bare.handoffConditions).toEqual([]);
    expect(() => normalize({ ...emptyConfig(), rules: null, handoffConditions: null } as never)).not.toThrow();
  });

  it('whitespace-only edits are not "dirty"', () => {
    const base = fromServer(saved);
    expect(isDirty({ ...base, businessName: '  Termiz Tort ', rules: ['A', '  '] }, base)).toBe(false);
    expect(isDirty({ ...base, rules: ['A', 'B'] }, base)).toBe(true);
    expect(isDirty({ ...base, languages: ['ru', 'uz'] }, { ...base, languages: ['uz', 'ru'] })).toBe(false);
  });

  it('validates what the server would reject, before sending', () => {
    const ok = { ...emptyConfig(), businessName: 'X' };
    expect(validateConfig(ok)).toBeNull();
    expect(validateConfig({ ...ok, businessName: ' ' })).toMatch(/nomini/);
    expect(validateConfig({ ...ok, languages: [] })).toMatch(/til/);
    expect(validateConfig({ ...ok, customInstructions: 'x'.repeat(2001) })).toMatch(/2000/);
    expect(validateConfig({ ...ok, rules: Array(31).fill('r') })).toMatch(/30/);
    expect(validateConfig({ ...ok, rules: ['r'.repeat(301)] })).toMatch(/300/);
  });

  it('normalize drops empty lines and turns blank text into null', () => {
    expect(normalize({ ...emptyConfig(), businessName: ' A ', tone: '  ', rules: [' x ', ''] })).toMatchObject({ businessName: 'A', tone: null, rules: ['x'] });
  });
});

'use client';

import { useState, type FormEvent } from 'react';
import { Modal } from '@/features/ui/Modal';
import type { Product } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useCreateProductMutation, useUpdateProductMutation } from './productsApi';
import { toForm, toInput, validate, type FormErrors, type FormState } from './productForm';

export function ProductForm({ product, onClose }: { product?: Product; onClose: () => void }) {
  const [f, setF] = useState<FormState>(() => toForm(product));
  const [errors, setErrors] = useState<FormErrors>({});
  const [create, creating] = useCreateProductMutation();
  const [update, updating] = useUpdateProductMutation();
  const [serverError, setServerError] = useState<string | null>(null);
  const busy = creating.isLoading || updating.isLoading;

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const text = (k: keyof FormState) => ({
    value: f[k] as string,
    onChange: (e: { target: { value: string } }) => set(k, e.target.value as never),
    'aria-invalid': errors[k] ? true : undefined,
  });
  const err = (k: keyof FormState) => errors[k] && <span role="alert" className="error small">{errors[k]}</span>;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = validate(f);
    setErrors(v);
    if (Object.keys(v).length) return;
    setServerError(null);
    const input = toInput(f);
    const r = product ? await update({ id: product.id, patch: input }) : await create(input);
    if ('error' in r) setServerError(errorText(r.error));
    else onClose();
  }

  return (
    <Modal title={product ? 'Mahsulotni tahrirlash' : 'Yangi mahsulot'} onClose={onClose} wide>
      <form className="form-grid" onSubmit={submit} noValidate>
        <label>
          Nomi *
          <input {...text('name')} maxLength={200} />
          {err('name')}
        </label>
        <label>
          Kod (SKU)
          <input {...text('sku')} maxLength={64} />
        </label>
        <label>
          Kategoriya
          <input {...text('category')} maxLength={100} />
        </label>
        <label>
          Narx
          <input {...text('price')} inputMode="decimal" placeholder="masalan: 150000" />
          {err('price')}
        </label>
        <label className="span2">
          Tavsif
          <textarea {...text('description')} rows={3} maxLength={2000} />
        </label>
        <label>
          O‘lchamlar (vergul bilan)
          <input {...text('sizes')} placeholder="1 kg, 2 kg" />
        </label>
        <label>
          Tarkibi (vergul bilan)
          <input {...text('ingredients')} />
        </label>
        <fieldset className="span2">
          <legend>Allergenlar</legend>
          <div className="radio-row">
            {(
              [
                ['unknown', 'Noma’lum (aytilmagan)'],
                ['none', 'Yo‘q (allergen yo‘q)'],
                ['list', 'Bor:'],
              ] as const
            ).map(([v, label]) => (
              <label key={v} className="inline">
                <input type="radio" name="allergen-mode" checked={f.allergenMode === v} onChange={() => set('allergenMode', v)} />
                {label}
              </label>
            ))}
          </div>
          <input
            {...text('allergens')}
            aria-label="Allergenlar ro‘yxati"
            disabled={f.allergenMode !== 'list'}
            placeholder="yong‘oq, sut, tuxum"
          />
          {err('allergens')}
          <span className="muted small">
            “Noma’lum” bo‘lsa AI mijozga allergen haqida kafolat bermaydi. “Yo‘q” faqat aniq bilsangiz tanlang.
          </span>
        </fieldset>
        <label>
          Teglar (vergul bilan)
          <input {...text('tags')} />
        </label>
        <label className="inline">
          <input type="checkbox" checked={f.isAvailable} onChange={(e) => set('isAvailable', e.target.checked)} />
          Sotuvda bor
        </label>
        <label className="span2">
          Rasm havolalari (har biri yangi qatorda)
          <textarea {...text('images')} rows={2} />
          {err('images')}
        </label>
        {serverError && (
          <p role="alert" className="error span2">
            {serverError}
          </p>
        )}
        <div className="form-actions span2">
          <button type="button" onClick={onClose}>
            Bekor qilish
          </button>
          <button type="submit" disabled={busy}>
            {busy ? 'Saqlanmoqda…' : 'Saqlash'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

'use client';

import { useEffect, useState } from 'react';
import type { Product } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import { ImportWizard } from './ImportWizard';
import { ProductForm } from './ProductForm';
import {
  useDeleteProductMutation,
  useListProductsInfiniteQuery,
  useReindexProductsMutation,
  useUpdateProductMutation,
} from './productsApi';

const money = (p: string | null) => (p === null ? '—' : `${Number(p).toLocaleString('uz-UZ')} so‘m`);

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function ProductsPage() {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const [search, setSearch] = useState('');
  const [available, setAvailable] = useState<boolean | undefined>(undefined);
  const debounced = useDebounced(search.trim() || undefined);
  const q = useListProductsInfiniteQuery({ search: debounced, available });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [reindex, reindexState] = useReindexProductsMutation();

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Mahsulotlar</h2>
        {isOwner && (
          <div className="head-actions">
            <button onClick={() => setImporting(true)}>Excel / CSV import</button>
            <button onClick={() => setEditing('new')}>+ Mahsulot</button>
          </div>
        )}
      </header>
      <div className="page-body">
        <div className="toolbar">
          <input
            type="search"
            placeholder="Nomi bo‘yicha qidirish…"
            aria-label="Qidirish"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Mavjudlik"
            value={available === undefined ? '' : String(available)}
            onChange={(e) => setAvailable(e.target.value === '' ? undefined : e.target.value === 'true')}
          >
            <option value="">Hammasi</option>
            <option value="true">Sotuvda bor</option>
            <option value="false">Sotuvda yo‘q</option>
          </select>
        </div>

        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">
              {errorText(q.error)}
            </p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {q.isSuccess && items.length === 0 && (
          <p className="muted">
            {debounced || available !== undefined
              ? 'Hech narsa topilmadi.'
              : isOwner
                ? 'Katalog bo‘sh. Excel faylni import qiling yoki mahsulot qo‘shing, shunda AI mijozlarga javob bera oladi.'
                : 'Katalog bo‘sh.'}
          </p>
        )}

        {items.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nomi</th>
                  <th>Kategoriya</th>
                  <th>Narx</th>
                  <th>Sotuvda</th>
                  <th>AI qidiruvi</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((p) => (
                  <Row key={p.id} p={p} isOwner={isOwner} onEdit={() => setEditing(p)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.hasNextPage && (
          <button className="more" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Yuklanmoqda…' : 'Yana ko‘rsatish'}
          </button>
        )}
        {isOwner && items.some((p) => !p.searchable) && (
          <p className="muted small">
            Ba’zi mahsulotlar hali “aqlli qidiruv”ga qo‘shilmagan (fon jarayoni bajaradi).{' '}
            <button className="link" disabled={reindexState.isLoading} onClick={() => reindex()}>
              Hozir yangilash
            </button>
            {reindexState.isSuccess && ' Navbatga qo‘yildi.'}
          </p>
        )}
      </div>

      {editing && <ProductForm product={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {importing && <ImportWizard onClose={() => setImporting(false)} />}
    </div>
  );
}

function Row({ p, isOwner, onEdit }: { p: Product; isOwner: boolean; onEdit: () => void }) {
  const [update, { isLoading, error }] = useUpdateProductMutation();
  const [remove, removing] = useDeleteProductMutation();
  const [confirm, setConfirm] = useState(false);
  // Show the new state at once; the list catches up when the server has answered.
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => {
    if (pending !== null && p.isAvailable === pending) setPending(null);
  }, [pending, p.isAvailable]);
  const shown = pending ?? p.isAvailable;

  async function toggle(next: boolean) {
    setPending(next);
    const r = await update({ id: p.id, patch: { isAvailable: next } });
    if ('error' in r) setPending(null); // back to the real value; the error is shown under the name
  }

  return (
    <tr className={shown ? '' : 'dim'}>
      <td>
        <strong>{p.name}</strong>
        {p.sku && <div className="muted small">{p.sku}</div>}
        {error && (
          <div role="alert" className="error small">
            {errorText(error)}
          </div>
        )}
      </td>
      <td>{p.category ?? '—'}</td>
      <td>{money(p.price)}</td>
      <td>
        <label className="inline">
          <input
            type="checkbox"
            checked={shown}
            disabled={isLoading}
            aria-label={`${p.name}: sotuvda bor`}
            onChange={(e) => toggle(e.target.checked)}
          />
        </label>
      </td>
      <td className="small">{p.searchable ? '✓' : <span className="muted">kutilmoqda</span>}</td>
      <td className="row-actions">
        {isOwner && !confirm && (
          <>
            <button onClick={onEdit}>Tahrirlash</button>
            <button onClick={() => setConfirm(true)}>O‘chirish</button>
          </>
        )}
        {isOwner && confirm && (
          <>
            <span className="small">O‘chirilsinmi?</span>
            <button className="danger" disabled={removing.isLoading} onClick={() => remove(p.id)}>
              Ha, o‘chirish
            </button>
            <button onClick={() => setConfirm(false)}>Yo‘q</button>
          </>
        )}
      </td>
    </tr>
  );
}

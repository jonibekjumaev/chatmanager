'use client';

import { useState, type FormEvent } from 'react';
import { Modal } from '@/features/ui/Modal';
import type { KnowledgeItem } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import {
  useCreateKnowledgeMutation,
  useDeleteKnowledgeMutation,
  useListKnowledgeQuery,
  useUpdateKnowledgeMutation,
} from './knowledgeApi';

const DEFAULT_LIMITS = { title: 120, content: 1500, perShop: 100 };

/** Facts about the shop that are not products: delivery, payment, hours, returns. The AI reads them. */
export function KnowledgePage() {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const q = useListKnowledgeQuery();
  const items = q.data?.items ?? [];
  const limits = q.data?.limits ?? DEFAULT_LIMITS;
  const [editing, setEditing] = useState<KnowledgeItem | 'new' | null>(null);

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Bilim bazasi</h2>
        {isOwner && (
          <div className="head-actions">
            <button disabled={items.length >= limits.perShop} onClick={() => setEditing('new')}>
              + Yozuv
            </button>
          </div>
        )}
      </header>
      <div className="page-body">
        <p className="muted small">
          Mahsulotdan boshqa narsalar: yetkazib berish, to‘lov, ish vaqti, manzil, qaytarish qoidalari. AI mijoz so‘raganda shu yerdan javob topadi. Har bir mavzuga alohida qisqa yozuv yozing.
        </p>
        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{errorText(q.error)}</p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {q.isSuccess && items.length === 0 && (
          <p className="muted">
            {isOwner ? 'Hali yozuv yo‘q. Masalan: “Yetkazib berish — Termiz bo‘ylab 20 000 so‘m, 200 000 dan yuqori bepul”.' : 'Hali yozuv yo‘q.'}
          </p>
        )}
        <div className="cards">
          {items.map((i) => (
            <Item key={i.id} item={i} isOwner={isOwner} onEdit={() => setEditing(i)} />
          ))}
        </div>
        {items.length > 0 && (
          <p className="muted small">
            {items.length} / {limits.perShop} yozuv
          </p>
        )}
      </div>
      {editing && <KnowledgeForm item={editing === 'new' ? undefined : editing} limits={limits} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Item({ item, isOwner, onEdit }: { item: KnowledgeItem; isOwner: boolean; onEdit: () => void }) {
  const [remove, removing] = useDeleteKnowledgeMutation();
  const [confirm, setConfirm] = useState(false);
  return (
    <article className="card-row">
      <h3>{item.title}</h3>
      <p className="pre">{item.content}</p>
      {removing.isError && <p role="alert" className="error small">{errorText(removing.error)}</p>}
      {isOwner && (
        <div className="row-actions">
          <button onClick={onEdit}>Tahrirlash</button>
          {confirm ? (
            <>
              <button className="danger" disabled={removing.isLoading} onClick={() => remove(item.id)}>
                Ha, o‘chirish
              </button>
              <button className="link" onClick={() => setConfirm(false)}>
                Bekor
              </button>
            </>
          ) : (
            <button className="link" onClick={() => setConfirm(true)}>
              O‘chirish
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function KnowledgeForm({ item, limits, onClose }: { item?: KnowledgeItem; limits: typeof DEFAULT_LIMITS; onClose: () => void }) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [content, setContent] = useState(item?.content ?? '');
  const [error, setError] = useState<string | null>(null);
  const [create, creating] = useCreateKnowledgeMutation();
  const [update, updating] = useUpdateKnowledgeMutation();
  const busy = creating.isLoading || updating.isLoading;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const t = title.trim();
    const c = content.trim();
    if (!t) return setError('Sarlavhani kiriting');
    if (!c) return setError('Matnni kiriting');
    if (t.length > limits.title) return setError(`Sarlavha ${limits.title} belgidan oshmasin`);
    if (c.length > limits.content) return setError(`Matn ${limits.content} belgidan oshmasin`);
    setError(null);
    const r = item ? await update({ id: item.id, title: t, content: c }) : await create({ title: t, content: c });
    if ('error' in r) setError(errorText(r.error));
    else onClose();
  }

  return (
    <Modal title={item ? 'Yozuvni tahrirlash' : 'Yangi yozuv'} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <label>
          Sarlavha *
          <input value={title} maxLength={limits.title} onChange={(e) => setTitle(e.target.value)} placeholder="masalan: Yetkazib berish" />
        </label>
        <label>
          Matn *
          <textarea rows={6} value={content} maxLength={limits.content} onChange={(e) => setContent(e.target.value)} />
          <span className="muted small">
            {content.length}/{limits.content}
          </span>
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="link" onClick={onClose}>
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

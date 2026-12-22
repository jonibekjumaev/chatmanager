'use client';

import { useState, type FormEvent } from 'react';
import { Modal } from '@/features/ui/Modal';
import type { Order, OrderStatus } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import {
  useAddOrderMutation,
  useDeleteOrderMutation,
  useGetCustomerQuery,
  useOptinLinkMutation,
  useUpdateCustomerMutation,
  useUpdateOrderMutation,
} from './crmApi';
import { money, SEGMENT_HINT, SEGMENT_LABEL } from './segments';

const STATUS: Record<OrderStatus, string> = { new: 'Jarayonda', done: 'Bajarildi', cancelled: 'Bekor qilindi' };

/** "250 000", "250000" and "250 000 so'm" all mean 250000. Returns null for anything else. */
export function parseAmount(s: string): number | null {
  const digits = s.replace(/[\s,.]/g, '').replace(/so['‘’]?m$/i, '');
  return /^\d{1,13}$/.test(digits) ? Number(digits) : null;
}

export function CustomerModal({ id, onClose }: { id: string; onClose: () => void }) {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const q = useGetCustomerQuery(id);
  const c = q.data;

  return (
    <Modal title={c?.name?.trim() || 'Mijoz'} onClose={onClose} wide>
      {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
      {q.isError && <p role="alert" className="error">{errorText(q.error)}</p>}
      {c && (
        <div className="stack">
          <p className="summary">
            {c.orders} ta xarid, jami <b>{money(c.totalSpent)}</b>
            {c.segment && (
              <>
                {' '}· <span title={SEGMENT_HINT[c.segment]}>{SEGMENT_LABEL[c.segment]}</span>
              </>
            )}
          </p>
          <Details id={id} name={c.name} phone={c.phone} notes={c.notes} readOnly={!isOwner} />
          <Consent id={id} channel={c.channel} optIn={c.marketingOptIn} reachable={c.canReceiveCampaigns} isOwner={isOwner} />
          <h4>Buyurtmalar</h4>
          {c.orderList.length === 0 && <p className="muted small">Hali buyurtma yo‘q.</p>}
          <ul className="cards">{c.orderList.map((o) => <OrderRow key={o.id} o={o} isOwner={isOwner} />)}</ul>
          {isOwner && <NewOrder customerId={id} />}
        </div>
      )}
    </Modal>
  );
}

function Details({ id, name, phone, notes, readOnly }: { id: string; name: string | null; phone: string | null; notes: string | null; readOnly: boolean }) {
  const [f, setF] = useState({ name: name ?? '', phone: phone ?? '', notes: notes ?? '' });
  const [update, st] = useUpdateCustomerMutation();
  const dirty = f.name.trim() !== (name ?? '') || f.phone.trim() !== (phone ?? '') || f.notes.trim() !== (notes ?? '');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <div className="stack">
      <label>
        Ism
        <input value={f.name} maxLength={100} disabled={readOnly} onChange={set('name')} />
      </label>
      <label>
        Telefon
        <input value={f.phone} maxLength={40} disabled={readOnly} placeholder="+998 90 123 45 67" onChange={set('phone')} />
      </label>
      <label>
        Izoh
        <textarea rows={2} value={f.notes} maxLength={2000} disabled={readOnly} onChange={set('notes')} />
      </label>
      {st.isError && <p role="alert" className="error small">{errorText(st.error)}</p>}
      {!readOnly && dirty && (
        <div className="form-actions">
          <button
            disabled={st.isLoading}
            onClick={() => update({ id, name: f.name.trim() || null, phone: f.phone.trim() || null, notes: f.notes.trim() || null })}
          >
            {st.isLoading ? 'Saqlanmoqda…' : 'Saqlash'}
          </button>
        </div>
      )}
    </div>
  );
}

function Consent({ id, channel, optIn, reachable, isOwner }: { id: string; channel: string; optIn: boolean; reachable: boolean; isOwner: boolean }) {
  const [make, st] = useOptinLinkMutation();
  const [copied, setCopied] = useState(false);
  if (channel !== 'telegram') return <p className="muted small">Kampaniyalar faqat Telegram mijozlariga yuboriladi.</p>;
  const link = st.data?.url;
  return (
    <div className="stack">
      <h4>Xabar yuborishga rozilik</h4>
      <p className="small">
        {reachable ? '✓ Mijoz rozi bo‘lgan: kampaniya xabarlarini oladi.' : optIn ? 'Rozi, lekin botga ulanmagan.' : 'Mijoz hali rozilik bermagan. Roziliksiz kampaniya yuborilmaydi.'}
      </p>
      {isOwner && !reachable && (
        <>
          <button disabled={st.isLoading} onClick={() => make(id)}>
            {st.isLoading ? 'Yaratilmoqda…' : 'Rozilik havolasini yaratish'}
          </button>
          {st.isError && <p role="alert" className="error small">{errorText(st.error)}</p>}
          {link && (
            <div className="stack">
              <p className="small muted">Shu havolani mijozga suhbatda yuboring. Bosganda Telegram botni ochadi va u “Start”ni bosadi (7 kun amal qiladi, bir marta ishlaydi).</p>
              <input readOnly value={link} aria-label="Rozilik havolasi" onFocus={(e) => e.currentTarget.select()} />
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  } catch {
                    /* the field is selectable: the owner can copy it by hand */
                  }
                }}
              >
                {copied ? 'Nusxalandi ✓' : 'Nusxalash'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OrderRow({ o, isOwner }: { o: Order; isOwner: boolean }) {
  const [update, u] = useUpdateOrderMutation();
  const [remove, r] = useDeleteOrderMutation();
  const [confirm, setConfirm] = useState(false);
  const date = new Date(o.orderedAt).toLocaleDateString('uz-UZ');
  return (
    <li className="card-row">
      <div className="lead-top">
        <strong>{money(o.amount)}</strong>
        <span className="muted small">{date}</span>
        {isOwner ? (
          <select aria-label="Buyurtma holati" value={o.status} disabled={u.isLoading} onChange={(e) => update({ id: o.id, status: e.target.value as OrderStatus })}>
            {(Object.keys(STATUS) as OrderStatus[]).map((s) => (
              <option key={s} value={s}>{STATUS[s]}</option>
            ))}
          </select>
        ) : (
          <span className="small">{STATUS[o.status]}</span>
        )}
      </div>
      {o.note && <p className="small pre">{o.note}</p>}
      {(u.isError || r.isError) && <p role="alert" className="error small">{errorText(u.error ?? r.error)}</p>}
      {isOwner && (
        <div className="row-actions">
          {confirm ? (
            <>
              <button className="danger" disabled={r.isLoading} onClick={() => remove(o.id)}>Ha, o‘chirish</button>
              <button className="link" onClick={() => setConfirm(false)}>Bekor</button>
            </>
          ) : (
            <button className="link" onClick={() => setConfirm(true)}>O‘chirish</button>
          )}
        </div>
      )}
    </li>
  );
}

function NewOrder({ customerId }: { customerId: string }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [add, st] = useAddOrderMutation();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = parseAmount(amount);
    if (n === null) return setError('Summani raqam bilan kiriting, masalan 250000');
    setError(null);
    const r = await add({ customerId, amount: n, note: note.trim() || null });
    if ('error' in r) setError(errorText(r.error));
    else {
      setAmount('');
      setNote('');
    }
  }
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <h4>Buyurtma qo‘shish</h4>
      <label>
        Summa (so‘m)
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250000" />
      </label>
      <label>
        Izoh
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="masalan: Praga tort 2 kg" />
      </label>
      {error && <p role="alert" className="error small">{error}</p>}
      <div className="form-actions">
        <button type="submit" disabled={st.isLoading}>{st.isLoading ? 'Saqlanmoqda…' : 'Qo‘shish'}</button>
      </div>
    </form>
  );
}

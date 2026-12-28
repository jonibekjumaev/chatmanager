'use client';

import { useState, type FormEvent } from 'react';
import { EmptyState } from '@/features/ui/Icons';
import { Modal } from '@/features/ui/Modal';
import type { Audience, Campaign } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import {
  useCancelCampaignMutation,
  useCreateCampaignMutation,
  useDeleteCampaignMutation,
  useListCampaignsQuery,
  usePreviewCampaignQuery,
  useSendCampaignMutation,
  useSegmentsQuery,
} from './crmApi';
import { audienceLabel, SEGMENT_HINT, SEGMENT_LABEL, SEGMENT_ORDER } from './segments';

const STATUS: Record<Campaign['status'], string> = {
  draft: 'Qoralama',
  sending: 'Yuborilmoqda…',
  done: 'Tugadi',
  cancelled: 'To‘xtatildi',
};
const DEFAULT_LIMITS = { name: 100, text: 1000, maxRecipients: 1000, startsPerDay: 3 };

export function CampaignsPage() {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  // While something is being sent, refresh the counters every few seconds.
  const [sending, setSending] = useState(false);
  const q = useListCampaignsQuery(undefined, { pollingInterval: sending ? 4000 : 0 });
  const items = q.data?.items ?? [];
  const limits = q.data?.limits ?? DEFAULT_LIMITS;
  const anySending = items.some((c) => c.status === 'sending');
  if (anySending !== sending) setSending(anySending);
  const [creating, setCreating] = useState(false);

  return (
    <div className="page">
      <header className="pane-head">
        <h2>
          Kampaniyalar
          <span className="sub">Mijozlar guruhiga Telegram orqali aksiya yuboring</span>
        </h2>
        {isOwner && (
          <div className="head-actions">
            <button onClick={() => setCreating(true)}>+ Kampaniya</button>
          </div>
        )}
      </header>
      <div className="page-body">
        <p className="muted small">
          Mijozlar guruhiga bot orqali xabar yuboring (masalan, 90 kundan beri kelmaganlarga aksiya). Faqat o‘zi rozilik bergan va botga ulangan Telegram mijozlariga yuboriladi; har xabarda “To‘xtatish: /stop” bor. Kuniga {limits.startsPerDay} tagacha kampaniya.
        </p>
        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{errorText(q.error)}</p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {q.isSuccess && items.length === 0 && <EmptyState title="Hali kampaniya yo‘q.">Yuqoridagi “+ Kampaniya” tugmasi bilan birinchisini yarating.</EmptyState>}
        <div className="cards">
          {items.map((c) => (
            <CampaignCard key={c.id} c={c} isOwner={isOwner} />
          ))}
        </div>
      </div>
      {creating && <CampaignForm limits={limits} onClose={() => setCreating(false)} />}
    </div>
  );
}

function CampaignCard({ c, isOwner }: { c: Campaign; isOwner: boolean }) {
  const [send, sendState] = useSendCampaignMutation();
  const [cancel, cancelState] = useCancelCampaignMutation();
  const [remove, removeState] = useDeleteCampaignMutation();
  const [confirm, setConfirm] = useState<'send' | 'cancel' | null>(null);
  const preview = usePreviewCampaignQuery(c.audience, { skip: c.status !== 'draft' || !isOwner });
  const { total, sent, failed, skipped, pending } = c.stats;
  const error = sendState.error ?? cancelState.error ?? removeState.error;
  const pct = total ? Math.round(((sent + failed + skipped) / total) * 100) : 0;

  return (
    <article className="card-row">
      <div className="lead-top">
        <h3>{c.name}</h3>
        <span className={`status status-${c.status}`}>{STATUS[c.status]}</span>
        <span className="muted small">{audienceLabel(c.audience)}</span>
      </div>
      <p className="pre">{c.text}</p>
      {c.status !== 'draft' && (
        <div className="usage">
          <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="small">
            Yuborildi: {sent} / {total}
            {failed > 0 && ` · xato: ${failed}`}
            {skipped > 0 && ` · o‘tkazib yuborildi: ${skipped}`}
            {pending > 0 && ` · kutmoqda: ${pending}`}
          </span>
        </div>
      )}
      {error && <p role="alert" className="error small">{errorText(error)}</p>}
      {isOwner && c.status === 'draft' && (
        <div className="row-actions">
          {preview.data && <span className="small">{preview.data.recipients} ta mijozga boradi</span>}
          {confirm === 'send' ? (
            <>
              <button disabled={sendState.isLoading} onClick={() => send(c.id).then(() => setConfirm(null))}>Ha, yuborish</button>
              <button className="link" onClick={() => setConfirm(null)}>Bekor</button>
            </>
          ) : (
            <button disabled={preview.data?.recipients === 0} onClick={() => setConfirm('send')}>Yuborish</button>
          )}
          <button className="link" disabled={removeState.isLoading} onClick={() => remove(c.id)}>O‘chirish</button>
        </div>
      )}
      {isOwner && c.status === 'sending' && (
        <div className="row-actions">
          {confirm === 'cancel' ? (
            <>
              <button className="danger" disabled={cancelState.isLoading} onClick={() => cancel(c.id).then(() => setConfirm(null))}>Ha, to‘xtatish</button>
              <button className="link" onClick={() => setConfirm(null)}>Yo‘q</button>
            </>
          ) : (
            <button className="link" onClick={() => setConfirm('cancel')}>To‘xtatish</button>
          )}
        </div>
      )}
    </article>
  );
}

function CampaignForm({ limits, onClose }: { limits: typeof DEFAULT_LIMITS; onClose: () => void }) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [audience, setAudience] = useState<Audience>('all');
  const [error, setError] = useState<string | null>(null);
  const [create, st] = useCreateCampaignMutation();
  const segs = useSegmentsQuery();
  const preview = usePreviewCampaignQuery(audience);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    const t = text.trim();
    if (!n) return setError('Nomini kiriting');
    if (!t) return setError('Xabar matnini kiriting');
    if (t.length > limits.text) return setError(`Matn ${limits.text} belgidan oshmasin`);
    setError(null);
    const r = await create({ name: n, text: t, audience });
    if ('error' in r) setError(errorText(r.error));
    else onClose();
  }

  return (
    <Modal title="Yangi kampaniya" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <label>
          Nomi *
          <input value={name} maxLength={limits.name} onChange={(e) => setName(e.target.value)} placeholder="masalan: Qaytib keling aksiyasi" />
        </label>
        <label>
          Kimlarga *
          <select value={audience} onChange={(e) => setAudience(e.target.value as Audience)}>
            <option value="all">{audienceLabel('all')}</option>
            {SEGMENT_ORDER.map((k) => {
              const s = segs.data?.find((x) => x.key === k);
              return (
                <option key={k} value={k}>
                  {SEGMENT_LABEL[k]}
                  {s ? ` (${s.reachable} ta yetadi)` : ''}
                </option>
              );
            })}
          </select>
          {audience !== 'all' && <span className="muted small">{SEGMENT_HINT[audience]}</span>}
        </label>
        <p className="small" role="status">
          {preview.data ? `${preview.data.recipients} ta mijozga yetadi (rozilik bergan va botga ulangan).` : 'Hisoblanmoqda…'}
        </p>
        <label>
          Xabar *
          <textarea rows={5} value={text} maxLength={limits.text} onChange={(e) => setText(e.target.value)} />
          <span className="muted small">
            {text.length}/{limits.text}. Boshida do‘kon nomi, oxirida “To‘xtatish: /stop” avtomatik qo‘shiladi.
          </span>
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="link" onClick={onClose}>Bekor qilish</button>
          <button type="submit" disabled={st.isLoading}>{st.isLoading ? 'Saqlanmoqda…' : 'Qoralama sifatida saqlash'}</button>
        </div>
      </form>
    </Modal>
  );
}

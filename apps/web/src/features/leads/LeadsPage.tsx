'use client';

import Link from 'next/link';
import { useState } from 'react';
import { localeOf, useI18n, useT } from '@/i18n';
import type { Lead, LeadStatus } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { parseAmount } from '@/features/crm/CustomerModal';
import { useConvertLeadMutation } from '@/features/crm/crmApi';
import { useAppSelector } from '@/store';
import { useListLeadsInfiniteQuery, useUpdateLeadMutation } from './leadsApi';

export const STATUS_LABEL: Record<LeadStatus, string> = {
  new: 'Yangi',
  contacted: 'Bog‘lanildi',
  won: 'Sotildi',
  lost: 'Rad etildi',
};
const FILTERS: { value: LeadStatus | undefined; label: string }[] = [
  { value: undefined, label: 'Hammasi' },
  { value: 'new', label: STATUS_LABEL.new },
  { value: 'contacted', label: STATUS_LABEL.contacted },
  { value: 'won', label: STATUS_LABEL.won },
  { value: 'lost', label: STATUS_LABEL.lost },
];

export function LeadsPage() {
  const t = useT();
  const [status, setStatus] = useState<LeadStatus | undefined>(undefined);
  const q = useListLeadsInfiniteQuery({ status });
  const leads = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="page">
      <header className="pane-head">
        <h2>{t('Buyurtmalar')}</h2>
      </header>
      <div className="page-body">
        <div className="tabs" role="tablist" aria-label={t('Holat bo‘yicha')}>
          {FILTERS.map((f) => (
            <button
              key={f.label}
              role="tab"
              aria-selected={status === f.value}
              className={`tab${status === f.value ? ' on' : ''}`}
              onClick={() => setStatus(f.value)}
            >
              {t(f.label)}
            </button>
          ))}
        </div>

        {q.isLoading && <p className="muted">{t('Yuklanmoqda…')}</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">
              {t(errorText(q.error))}
            </p>
            <button onClick={() => q.refetch()}>{t('Qayta urinish')}</button>
          </div>
        )}
        {q.isSuccess && leads.length === 0 && (
          <p className="muted">
            {status ? t('Bu holatda buyurtma yo‘q.') : t('Hozircha buyurtma yo‘q. AI mijozdan ism va telefon olishi bilan shu yerda paydo bo‘ladi.')}
          </p>
        )}
        <ul className="cards">
          {leads.map((l) => (
            <LeadCard key={l.id} lead={l} />
          ))}
        </ul>
        {q.hasNextPage && (
          <button className="more" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? t('Yuklanmoqda…') : t('Yana ko‘rsatish')}
          </button>
        )}
      </div>
    </div>
  );
}

function LeadCard({ lead }: { lead: Lead }) {
  const t = useT();
  const { lang } = useI18n();
  const [update, { isLoading, error }] = useUpdateLeadMutation();
  const [note, setNote] = useState(lead.note ?? '');
  const dirty = note.trim() !== (lead.note ?? '');
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const [convert, conv] = useConvertLeadMutation();
  const [asking, setAsking] = useState(false);
  const [amount, setAmount] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  async function submitConvert() {
    const n = parseAmount(amount);
    if (n === null) return setAmountError('Summani raqam bilan kiriting, masalan 250000');
    setAmountError(null);
    const r = await convert({ id: lead.id, amount: n });
    if (!('error' in r)) setAsking(false);
  }
  const date = new Date(lead.createdAt).toLocaleString(localeOf(lang), { dateStyle: 'short', timeStyle: 'short' });

  return (
    <li className={`lead status-${lead.status}`}>
      <div className="lead-top">
        <strong>{lead.name}</strong>
        <a href={`tel:${lead.phone}`}>{lead.phone}</a>
        <span className="muted small">{date}</span>
        {lead.conversationId && (
          <Link href={`/inbox?c=${lead.conversationId}`} className="small">
            {t('Suhbatni ochish')}
          </Link>
        )}
      </div>
      <div className="lead-actions">
        <label className="small">
          {t('Holat')}
          <select
            value={lead.status}
            disabled={isLoading}
            onChange={(e) => update({ id: lead.id, status: e.target.value as LeadStatus })}
          >
            {(Object.keys(STATUS_LABEL) as LeadStatus[]).map((s) => (
              <option key={s} value={s}>
                {t(STATUS_LABEL[s])}
              </option>
            ))}
          </select>
        </label>
        <label className="small grow">
          {t('Izoh')}
          <input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </label>
        {dirty && (
          <button disabled={isLoading} onClick={() => update({ id: lead.id, note: note.trim() || null })}>
            {t('Saqlash')}
          </button>
        )}
      </div>
      {isOwner && lead.status !== 'won' && (
        <div className="lead-actions">
          {asking ? (
            <>
              <label className="small">
                {t('Sotuv summasi (so‘m)')}
                <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250000" />
              </label>
              <button disabled={conv.isLoading} onClick={submitConvert}>{t('Saqlash')}</button>
              <button className="link" onClick={() => setAsking(false)}>{t('Bekor')}</button>
            </>
          ) : (
            <button className="link" onClick={() => setAsking(true)}>{t('Sotuvga aylantirish')}</button>
          )}
        </div>
      )}
      {(amountError || conv.error) && (
        <p role="alert" className="error small">
          {t(amountError ?? errorText(conv.error))}
        </p>
      )}
      {error && (
        <p role="alert" className="error small">
          {t(errorText(error))}
        </p>
      )}
    </li>
  );
}

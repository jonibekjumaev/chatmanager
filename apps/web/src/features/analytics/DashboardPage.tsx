'use client';

import Link from 'next/link';
import { useState } from 'react';
import { localeOf, useI18n, useT } from '@/i18n';
import { parseAmount } from '@/features/crm/CustomerModal';
import { useConvertLeadMutation } from '@/features/crm/crmApi';
import { errorText } from '@/store/baseApi';
import { useGetSubscriptionQuery, subscriptionText } from '@/features/subscription/subscriptionApi';
import { useGetSummaryQuery, type DashboardSummary } from './analyticsApi';

const PERIODS = [
  { days: 1, label: 'Bugun' },
  { days: 7, label: '7 kun' },
  { days: 30, label: '30 kun' },
];
const MODE: Record<string, string> = { ai: 'AI', human: 'Operator', paused: 'Pauza' };

/** The owner's overview: today, last 7 or 30 days. */
export function DashboardPage() {
  const t = useT();
  const [days, setDays] = useState(7);
  const q = useGetSummaryQuery(days);
  const r = q.data;
  const sub = useGetSubscriptionQuery().data;

  return (
    <div className="page">
      <header className="pane-head">
        <h2>{t('Boshqaruv')}</h2>
        <div className="tabs" role="tablist" aria-label={t('Davr')}>
          {PERIODS.map((p) => (
            <button key={p.days} role="tab" aria-selected={days === p.days} className={days === p.days ? 'active' : ''} onClick={() => setDays(p.days)}>
              {t(p.label)}
            </button>
          ))}
        </div>
      </header>
      <div className="page-body">
        {sub && (
          <p className="small" aria-label={t('Tarif')}>
            <strong>{t('Tarif:')}</strong> {subscriptionText(sub, t)}
            {sub.tokens.limit > 0 && <span className="muted"> · {t('AI limiti bu oy: {p}%', { p: Math.round((sub.tokens.used / sub.tokens.limit) * 100) })}</span>}
          </p>
        )}
        {q.isLoading && <p className="muted">{t('Yuklanmoqda…')}</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{t(errorText(q.error))}</p>
            <button onClick={() => q.refetch()}>{t('Qayta urinish')}</button>
          </div>
        )}
        {r && <Content r={r} />}
      </div>
    </div>
  );
}

function Delta({ cur, prev }: { cur: number; prev: number }) {
  const t = useT();
  if (prev === 0 && cur === 0) return <span className="muted small">{t('oldingi davrda ham yo‘q')}</span>;
  if (prev === 0) return <span className="muted small">{t('oldingi davrda 0 edi')}</span>;
  const d = Math.round(((cur - prev) / prev) * 100);
  return <span className="muted small">{d >= 0 ? '+' : ''}{d}% ({t('oldin: {n}', { n: prev })})</span>;
}

function Stat({ label, value, children }: { label: string; value: string | number; children?: React.ReactNode }) {
  return (
    <div className="card-row" role="group" aria-label={label}>
      <span className="muted small">{label}</span>
      <strong style={{ fontSize: 26 }}>{value}</strong>
      {children}
    </div>
  );
}

const pctText = (p: number | null) => (p === null ? '—' : `${p}%`);

function Content({ r }: { r: DashboardSummary }) {
  const t = useT();
  const { lang } = useI18n();
  const money = (n: number) => `${n.toLocaleString(localeOf(lang)).replace(/\u00a0/g, ' ')} ${t('so‘m')}`;
  const max = Math.max(1, ...r.byDay.map((d) => d.telegram + d.instagram));
  return (
    <>
      <div className="cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        <Stat label={t('Yangi lead’lar')} value={r.leads.count}>
          <Delta cur={r.leads.count} prev={r.leads.previous} />
        </Stat>
        <Stat label={t('Suhbatlar')} value={r.conversations.count}>
          <Delta cur={r.conversations.count} prev={r.conversations.previous} />
        </Stat>
        <Stat label={t('AI o‘zi hal qildi')} value={pctText(r.aiResolved.percent)}>
          <span className="muted small">{t('{a} / {b} suhbat', { a: r.aiResolved.count, b: r.aiResolved.of })}</span>
        </Stat>
        <Stat label={t('Ish vaqtidan tashqari')} value={r.afterHours.configured ? r.afterHours.messages : '—'}>
          {r.afterHours.configured ? (
            <span className="muted small">{t('{n} suhbat, ish vaqti {h}', { n: r.afterHours.conversations, h: r.afterHours.hours ?? '' })}</span>
          ) : (
            <span className="muted small">{t('AI sozlamalarida ish vaqtini “9-18” ko‘rinishida yozing')}</span>
          )}
        </Stat>
        <Stat label={t('Buyurtmalar')} value={r.orders.count}>
          <span className="muted small">{money(r.orders.revenue)} · {t('lead → buyurtma')} {pctText(r.orders.leadConversionPercent)}</span>
        </Stat>
        <Stat label={t('Lead’ga aylanish')} value={pctText(r.leadRate.ai.percent)}>
          <span className="muted small">{t('AI: {a}/{b} · odam qo‘shilgan: {c}/{d} ({p})', { a: r.leadRate.ai.leads, b: r.leadRate.ai.chats, c: r.leadRate.human.leads, d: r.leadRate.human.chats, p: pctText(r.leadRate.human.percent) })}</span>
        </Stat>
      </div>

      <section aria-label={t('Kunlar bo‘yicha suhbatlar')}>
        <h3>{t('Kunlar bo‘yicha suhbatlar')}</h3>
        <div role="img" aria-label={t('Kunlik suhbatlar diagrammasi')} style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 110 }}>
          {r.byDay.map((d) => {
            const total = d.telegram + d.instagram;
            return (
              <div key={d.date} title={`${d.date}: Telegram ${d.telegram}, Instagram ${d.instagram}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' }}>
                <div style={{ height: `${(d.instagram / max) * 100}%`, background: 'var(--danger)', minHeight: d.instagram ? 2 : 0 }} />
                <div style={{ height: `${(d.telegram / max) * 100}%`, background: 'var(--brand)', minHeight: d.telegram ? 2 : 0 }} />
                <span className="muted small" style={{ textAlign: 'center' }}>{total}</span>
              </div>
            );
          })}
        </div>
        <p className="muted small">{t('Telegram ko‘k, Instagram qizil. Har ustun ostida o‘sha kundagi suhbatlar soni.')}</p>
      </section>

      <section aria-label={t('Yangi lead’lar')}>
        <h3>{t('Yangi lead’lar')}</h3>
        {r.newLeads.length === 0 ? <p className="muted">{t('Yangi lead yo‘q.')}</p> : <div className="cards">{r.newLeads.map((l) => <NewLead key={l.id} lead={l} />)}</div>}
      </section>

      <section aria-label={t('Top mahsulotlar')}>
        <h3>{t('Top 5 mahsulot')}</h3>
        {r.topProducts.length === 0 ? (
          <p className="muted">{t('Hali ma’lumot yo‘q.')}</p>
        ) : (
          <table className="responsive">
            <thead><tr><th>{t('Mahsulot')}</th><th>{t('So‘radi')}</th><th>{t('Lead')}</th><th>{t('Sotildi')}</th></tr></thead>
            <tbody>
              {r.topProducts.map((p) => (
                <tr key={p.id}>
                  <td data-label={t('Mahsulot')}>{p.name}</td><td data-label={t('So‘radi')}>{p.asked}</td><td data-label={t('Lead')}>{p.leads}</td><td data-label={t('Sotildi')}>{p.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="small"><Link href="/demand">{t('Batafsil: Talab sahifasi')}</Link></p>
      </section>

      <div className="cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <section aria-label={t('Katalogda yo‘q')}>
          <h3>{t('Katalogda yo‘q, lekin so‘ralgan')}</h3>
          {r.missing.length === 0 ? <p className="muted">{t('Yo‘q.')}</p> : <ul>{r.missing.map((m) => <li key={m.query}>{m.query} <span className="muted small">({m.asked})</span></li>)}</ul>}
        </section>
        <section aria-label={t('Tugagan, lekin so‘ralgan')}>
          <h3>{t('Tugagan, lekin so‘ralgan')}</h3>
          {r.soldOut.length === 0 ? <p className="muted">{t('Yo‘q.')}</p> : <ul>{r.soldOut.map((p) => <li key={p.id}>{p.name} <span className="muted small">({p.asked})</span></li>)}</ul>}
        </section>
      </div>

      <section aria-label={t('So‘nggi suhbatlar')}>
        <h3>{t('So‘nggi suhbatlar')}</h3>
        {r.recent.length === 0 ? (
          <p className="muted">{t('Hali suhbat yo‘q.')}</p>
        ) : (
          <div className="cards">
            {r.recent.map((c) => (
              <Link key={c.id} href={`/inbox?c=${c.id}`} className="card-row">
                <strong>{c.name ?? t('Noma‘lum mijoz')} <span className={`chip mode-${c.mode}`}>{t(MODE[c.mode] ?? c.mode)}</span></strong>
                <span className="muted small">{c.lastMessageText ?? ''}</span>
                {c.mode === 'human' && c.handoffReason && <span className="small">{t('Sabab: {r}', { r: c.handoffReason })}</span>}
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/** One click to "this lead bought": asks only for the amount. */
function NewLead({ lead }: { lead: DashboardSummary['newLeads'][number] }) {
  const t = useT();
  const [convert, res] = useConvertLeadMutation();
  const [asking, setAsking] = useState(false);
  const [amount, setAmount] = useState('');
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    const n = parseAmount(amount);
    if (n === null) return setErr('Summani raqam bilan kiriting, masalan 250000');
    setErr(null);
    const r = await convert({ id: lead.id, amount: n });
    if (!('error' in r)) setAsking(false);
  }

  return (
    <div className="card-row">
      <strong>{lead.name} <a href={`tel:${lead.phone}`} className="small">{lead.phone}</a></strong>
      {lead.product && <span className="muted small">{lead.product}</span>}
      {asking ? (
        <div className="lead-actions">
          <label className="small">
            {t('Sotuv summasi (so‘m)')}
            <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250000" />
          </label>
          <button disabled={res.isLoading} onClick={submit}>{t('Saqlash')}</button>
          <button className="link" onClick={() => setAsking(false)}>{t('Bekor')}</button>
        </div>
      ) : (
        <button className="link" onClick={() => setAsking(true)}>{t('Buyurtma bo‘ldi')}</button>
      )}
      {err && <p role="alert" className="error">{t(err)}</p>}
      {res.isError && <p role="alert" className="error">{t(errorText(res.error))}</p>}
    </div>
  );
}

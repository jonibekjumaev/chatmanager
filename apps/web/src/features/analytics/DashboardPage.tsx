'use client';

import Link from 'next/link';
import { useState } from 'react';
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
const money = (n: number) => `${n.toLocaleString('uz-UZ').replace(/\u00a0/g, ' ')} so‘m`;

/** The owner's overview: today, last 7 or 30 days. */
export function DashboardPage() {
  const [days, setDays] = useState(7);
  const q = useGetSummaryQuery(days);
  const r = q.data;
  const sub = useGetSubscriptionQuery().data;

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Boshqaruv</h2>
        <div className="tabs" role="tablist" aria-label="Davr">
          {PERIODS.map((p) => (
            <button key={p.days} role="tab" aria-selected={days === p.days} className={days === p.days ? 'active' : ''} onClick={() => setDays(p.days)}>
              {p.label}
            </button>
          ))}
        </div>
      </header>
      <div className="page-body">
        {sub && (
          <p className="small" aria-label="Tarif">
            <strong>Tarif:</strong> {subscriptionText(sub)}
            {sub.tokens.limit > 0 && <span className="muted"> · AI limiti bu oy: {Math.round((sub.tokens.used / sub.tokens.limit) * 100)}%</span>}
          </p>
        )}
        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{errorText(q.error)}</p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {r && <Content r={r} />}
      </div>
    </div>
  );
}

function Delta({ cur, prev }: { cur: number; prev: number }) {
  if (prev === 0 && cur === 0) return <span className="muted small">oldingi davrda ham yo‘q</span>;
  if (prev === 0) return <span className="muted small">oldingi davrda 0 edi</span>;
  const d = Math.round(((cur - prev) / prev) * 100);
  return <span className="muted small">{d >= 0 ? '+' : ''}{d}% (oldin: {prev})</span>;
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
  const max = Math.max(1, ...r.byDay.map((d) => d.telegram + d.instagram));
  return (
    <>
      <div className="cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        <Stat label="Yangi lead’lar" value={r.leads.count}>
          <Delta cur={r.leads.count} prev={r.leads.previous} />
        </Stat>
        <Stat label="Suhbatlar" value={r.conversations.count}>
          <Delta cur={r.conversations.count} prev={r.conversations.previous} />
        </Stat>
        <Stat label="AI o‘zi hal qildi" value={pctText(r.aiResolved.percent)}>
          <span className="muted small">{r.aiResolved.count} / {r.aiResolved.of} suhbat</span>
        </Stat>
        <Stat label="Ish vaqtidan tashqari" value={r.afterHours.configured ? r.afterHours.messages : '—'}>
          {r.afterHours.configured ? (
            <span className="muted small">{r.afterHours.conversations} suhbat, ish vaqti {r.afterHours.hours}</span>
          ) : (
            <span className="muted small">AI sozlamalarida ish vaqtini “9-18” ko‘rinishida yozing</span>
          )}
        </Stat>
        <Stat label="Buyurtmalar" value={r.orders.count}>
          <span className="muted small">{money(r.orders.revenue)} · lead → buyurtma {pctText(r.orders.leadConversionPercent)}</span>
        </Stat>
        <Stat label="Lead’ga aylanish" value={pctText(r.leadRate.ai.percent)}>
          <span className="muted small">AI: {r.leadRate.ai.leads}/{r.leadRate.ai.chats} · odam qo‘shilgan: {r.leadRate.human.leads}/{r.leadRate.human.chats} ({pctText(r.leadRate.human.percent)})</span>
        </Stat>
      </div>

      <section aria-label="Kunlar bo‘yicha suhbatlar">
        <h3>Kunlar bo‘yicha suhbatlar</h3>
        <div role="img" aria-label="Kunlik suhbatlar diagrammasi" style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 110 }}>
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
        <p className="muted small">Telegram ko‘k, Instagram qizil. Har ustun ostida o‘sha kundagi suhbatlar soni.</p>
      </section>

      <section aria-label="Yangi lead’lar">
        <h3>Yangi lead’lar</h3>
        {r.newLeads.length === 0 ? <p className="muted">Yangi lead yo‘q.</p> : <div className="cards">{r.newLeads.map((l) => <NewLead key={l.id} lead={l} />)}</div>}
      </section>

      <section aria-label="Top mahsulotlar">
        <h3>Top 5 mahsulot</h3>
        {r.topProducts.length === 0 ? (
          <p className="muted">Hali ma’lumot yo‘q.</p>
        ) : (
          <table className="responsive">
            <thead><tr><th>Mahsulot</th><th>So‘radi</th><th>Lead</th><th>Sotildi</th></tr></thead>
            <tbody>
              {r.topProducts.map((p) => (
                <tr key={p.id}>
                  <td data-label="Mahsulot">{p.name}</td><td data-label="So‘radi">{p.asked}</td><td data-label="Lead">{p.leads}</td><td data-label="Sotildi">{p.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="small"><Link href="/demand">Batafsil: Talab sahifasi</Link></p>
      </section>

      <div className="cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <section aria-label="Katalogda yo‘q">
          <h3>Katalogda yo‘q, lekin so‘ralgan</h3>
          {r.missing.length === 0 ? <p className="muted">Yo‘q.</p> : <ul>{r.missing.map((m) => <li key={m.query}>{m.query} <span className="muted small">({m.asked})</span></li>)}</ul>}
        </section>
        <section aria-label="Tugagan, lekin so‘ralgan">
          <h3>Tugagan, lekin so‘ralgan</h3>
          {r.soldOut.length === 0 ? <p className="muted">Yo‘q.</p> : <ul>{r.soldOut.map((p) => <li key={p.id}>{p.name} <span className="muted small">({p.asked})</span></li>)}</ul>}
        </section>
      </div>

      <section aria-label="So‘nggi suhbatlar">
        <h3>So‘nggi suhbatlar</h3>
        {r.recent.length === 0 ? (
          <p className="muted">Hali suhbat yo‘q.</p>
        ) : (
          <div className="cards">
            {r.recent.map((c) => (
              <Link key={c.id} href={`/inbox?c=${c.id}`} className="card-row">
                <strong>{c.name ?? 'Noma’lum mijoz'} <span className={`chip mode-${c.mode}`}>{MODE[c.mode] ?? c.mode}</span></strong>
                <span className="muted small">{c.lastMessageText ?? ''}</span>
                {c.mode === 'human' && c.handoffReason && <span className="small">Sabab: {c.handoffReason}</span>}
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
            Sotuv summasi (so‘m)
            <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250000" />
          </label>
          <button disabled={res.isLoading} onClick={submit}>Saqlash</button>
          <button className="link" onClick={() => setAsking(false)}>Bekor</button>
        </div>
      ) : (
        <button className="link" onClick={() => setAsking(true)}>Buyurtma bo‘ldi</button>
      )}
      {err && <p role="alert" className="error">{err}</p>}
      {res.isError && <p role="alert" className="error">{errorText(res.error)}</p>}
    </div>
  );
}

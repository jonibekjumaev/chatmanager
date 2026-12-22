'use client';

import { useEffect, useState } from 'react';
import type { Customer, SegmentKey } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { CustomerModal } from './CustomerModal';
import { useListCustomersQuery, useSegmentsQuery } from './crmApi';
import { money, SEGMENT_HINT, SEGMENT_LABEL, SEGMENT_ORDER } from './segments';

const PAGE = 30;

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function CustomersPage() {
  const [segment, setSegment] = useState<SegmentKey | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const debounced = useDebounced(search.trim() || undefined);
  const segs = useSegmentsQuery();
  const q = useListCustomersQuery({ search: debounced, segment, limit });
  const items = q.data?.items ?? [];
  const count = (k: SegmentKey) => segs.data?.find((s) => s.key === k)?.customers;

  // A new filter starts from the first page again.
  useEffect(() => setLimit(PAGE), [debounced, segment]);

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Mijozlar</h2>
      </header>
      <div className="page-body">
        <div className="tabs" role="tablist" aria-label="Guruh bo‘yicha">
          <button role="tab" aria-selected={segment === undefined} className={`tab${segment === undefined ? ' on' : ''}`} onClick={() => setSegment(undefined)}>
            Hammasi
          </button>
          {SEGMENT_ORDER.map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={segment === k}
              className={`tab${segment === k ? ' on' : ''}`}
              title={SEGMENT_HINT[k]}
              onClick={() => setSegment(k)}
            >
              {SEGMENT_LABEL[k]}
              {count(k) !== undefined && ` (${count(k)})`}
            </button>
          ))}
        </div>
        {segment && <p className="muted small">{SEGMENT_HINT[segment]}</p>}
        <div className="toolbar">
          <input type="search" aria-label="Qidirish" placeholder="Ism yoki telefon…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>

        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{errorText(q.error)}</p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {q.isSuccess && items.length === 0 && (
          <p className="muted">{debounced || segment ? 'Hech kim topilmadi.' : 'Hali mijoz yo‘q. Birinchi xabar kelgach shu yerda paydo bo‘ladi.'}</p>
        )}
        {items.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Mijoz</th>
                  <th>Telefon</th>
                  <th>Xaridlar</th>
                  <th>Jami</th>
                  <th>Guruh</th>
                  <th>Xabar olishga</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <Row key={c.id} c={c} onOpen={() => setOpen(c.id)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.data && q.data.total > items.length && (
          <button className="more" disabled={q.isFetching} onClick={() => setLimit((l) => l + PAGE)}>
            {q.isFetching ? 'Yuklanmoqda…' : `Yana ko‘rsatish (${items.length} / ${q.data.total})`}
          </button>
        )}
      </div>
      {open && <CustomerModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Row({ c, onOpen }: { c: Customer; onOpen: () => void }) {
  const name = c.name?.trim() || 'Noma‘lum mijoz';
  return (
    <tr>
      <td>
        <button className="link" onClick={onOpen} aria-label={`${name}: ochish`}>
          {name}
        </button>
        <span className="muted small"> {c.channel === 'instagram' ? 'Instagram' : c.channel === 'telegram' ? 'Telegram' : ''}</span>
      </td>
      <td>{c.phone ?? '—'}</td>
      <td>{c.orders}</td>
      <td>{c.orders ? money(c.totalSpent) : '—'}</td>
      <td>{c.segment ? SEGMENT_LABEL[c.segment] : '—'}</td>
      <td>{c.canReceiveCampaigns ? '✓ Ha' : c.marketingOptIn ? 'Ulanmagan' : 'Yo‘q'}</td>
    </tr>
  );
}

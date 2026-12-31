'use client';

import { useState } from 'react';
import { useT } from '@/i18n';
import { errorText } from '@/store/baseApi';
import { useGetDemandQuery, type DemandProduct } from './analyticsApi';

const PERIODS = [
  { days: 1, label: 'Bugun' },
  { days: 7, label: '7 kun' },
  { days: 30, label: '30 kun' },
  { days: 90, label: '90 kun' },
];

/** What customers ask for: top products, the funnel, what the catalog lacks, what is sold out. Owner only. */
export function DemandPage() {
  const t = useT();
  const [days, setDays] = useState(30);
  const q = useGetDemandQuery(days);
  const r = q.data;
  const empty = r && r.funnel.asked === 0 && r.missing.length === 0;

  return (
    <div className="page">
      <header className="pane-head">
        <h2>{t('Talab')}</h2>
        <div className="tabs" role="tablist" aria-label={t('Davr')}>
          {PERIODS.map((p) => (
            <button key={p.days} role="tab" aria-selected={days === p.days} className={days === p.days ? 'active' : ''} onClick={() => setDays(p.days)}>
              {t(p.label)}
            </button>
          ))}
        </div>
      </header>
      <div className="page-body">
        <p className="muted small">
          {t('AI mijozlar uchun mahsulot qidirganda shu yerga yoziladi. Bir mijoz bir mahsulotni bir necha marta so‘rasa, bitta so‘rov hisoblanadi.')}
        </p>
        {q.isLoading && <p className="muted">{t('Yuklanmoqda…')}</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{t(errorText(q.error))}</p>
            <button onClick={() => q.refetch()}>{t('Qayta urinish')}</button>
          </div>
        )}
        {empty && <p className="muted">{t('Bu davrda hali so‘rovlar yo‘q. Mijozlar yozganda, ma’lumotlar shu yerda to‘planadi.')}</p>}
        {r && !empty && (
          <>
            <section aria-label={t('Voronka')}>
              <h3>{t('Voronka')}</h3>
              <div className="cards">
                <Step label={t('Mahsulot so‘radi')} n={r.funnel.asked} of={r.funnel.asked} />
                <Step label={t('Buyurtma (lead) qoldirdi')} n={r.funnel.leads} of={r.funnel.asked} />
                <Step label={t('Sotib oldi')} n={r.funnel.orders} of={r.funnel.asked} />
              </div>
            </section>

            <section aria-label={t('Eng ko‘p so‘ralgan mahsulotlar')}>
              <h3>{t('Eng ko‘p so‘ralgan mahsulotlar')}</h3>
              {r.top.length === 0 ? <p className="muted">{t('Hali yo‘q.')}</p> : <ProductTable rows={r.top} />}
            </section>

            <section aria-label={t('Katalogda yo‘q')}>
              <h3>{t('Katalogda yo‘q, lekin so‘ralgan')}</h3>
              <p className="muted small">{t('Mijozlar shularni qidirdi, lekin AI topolmadi. Qo‘shishni o‘ylab ko‘ring.')}</p>
              {r.missing.length === 0 ? (
                <p className="muted">{t('Yo‘q.')}</p>
              ) : (
                <table className="responsive">
                  <thead><tr><th>{t('So‘rov')}</th><th>{t('Necha mijoz')}</th></tr></thead>
                  <tbody>
                    {r.missing.map((m) => (
                      <tr key={m.query.toLowerCase().trim()}>
                        <td data-label={t('So‘rov')}>{m.query}</td>
                        <td data-label={t('Necha mijoz')}>{m.asked}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section aria-label={t('Tugagan, lekin so‘ralgan')}>
              <h3>{t('Tugagan, lekin so‘ralgan')}</h3>
              <p className="muted small">{t('Hozir “mavjud emas” deb belgilangan, lekin mijozlar so‘rayapti.')}</p>
              {r.soldOut.length === 0 ? <p className="muted">{t('Yo‘q.')}</p> : <ProductTable rows={r.soldOut} />}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function Step({ label, n, of }: { label: string; n: number; of: number }) {
  const t = useT();
  const pct = of > 0 ? Math.round((n / of) * 100) : 0;
  return (
    <div className="card-row">
      <strong>{label}</strong>
      <span>{t('{n} ta mijoz', { n })} · {pct}%</span>
    </div>
  );
}

function ProductTable({ rows }: { rows: DemandProduct[] }) {
  const t = useT();
  return (
    <table className="responsive">
      <thead><tr><th>{t('Mahsulot')}</th><th>{t('So‘radi')}</th><th>{t('Lead')}</th><th>{t('Sotildi')}</th></tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id}>
            <td data-label={t('Mahsulot')}>{p.name}{!p.isAvailable && <> <span className="chip mode-human">{t('tugagan')}</span></>}</td>
            <td data-label={t('So‘radi')}>{p.asked}</td>
            <td data-label={t('Lead')}>{p.leads}</td>
            <td data-label={t('Sotildi')}>{p.orders}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

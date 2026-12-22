'use client';

import { useGetAiUsageQuery } from './agentApi';

const fmt = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ');

/** This month's AI usage against the shop's limit. Hidden when it cannot be loaded: it is only information. */
export function UsageBar() {
  const { data } = useGetAiUsageQuery();
  if (!data || typeof data.used !== 'number') return null;
  const unlimited = data.limit === 0;
  const pct = unlimited ? 0 : Math.min(100, Math.round((data.used / data.limit) * 100));
  const over = !unlimited && data.used >= data.limit;
  return (
    <div className="usage" aria-label="AI oylik sarfi">
      <div className="small">
        Shu oy AI sarfi ({data.month}): <b>{fmt(data.used)}</b> token {unlimited ? '(cheklovsiz)' : `/ ${fmt(data.limit)}`}
      </div>
      {!unlimited && (
        <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={over ? 'fill over' : pct >= 80 ? 'fill warn' : 'fill'} style={{ width: `${pct}%` }} />
        </div>
      )}
      {over && (
        <p role="alert" className="error small">
          Oylik limit tugadi: AI javob bermaydi, mijozlar sizga yo‘naltiriladi. Limitni oshirish uchun administratorga murojaat qiling.
        </p>
      )}
    </div>
  );
}

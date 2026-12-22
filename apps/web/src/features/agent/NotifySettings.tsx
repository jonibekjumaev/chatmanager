'use client';

import { useEffect, useState } from 'react';
import { useAppSelector } from '@/store';
import { errorText } from '@/store/baseApi';
import {
  useDisconnectTelegramMutation,
  useGetNotifySettingsQuery,
  useNotifyHistoryQuery,
  usePatchNotifySettingsMutation,
  useSendTestNotificationMutation,
  useTelegramLinkMutation,
} from './agentApi';

const KIND: Record<string, string> = { lead: 'Yangi buyurtma', handoff: 'Operator kerak', test: 'Sinov xabari' };
const STATUS: Record<string, string> = { pending: 'kutilmoqda', sent: 'yuborildi', failed: 'yuborilmadi' };

export function NotifySettings() {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const settings = useGetNotifySettingsQuery();
  const history = useNotifyHistoryQuery(undefined, { pollingInterval: 15_000 });
  const [patch, patching] = usePatchNotifySettingsMutation();
  const [getLink, linkState] = useTelegramLinkMutation();
  const [disconnect] = useDisconnectTelegramMutation();
  const [sendTest, testState] = useSendTestNotificationMutation();
  const [phone, setPhone] = useState('');
  const s = settings.data;

  useEffect(() => {
    if (s) setPhone(s.phone ?? '');
  }, [s]);

  if (settings.isLoading) return <p className="muted">Yuklanmoqda…</p>;
  if (settings.isError || !s) return <p role="alert" className="error">{errorText(settings.error)}</p>;

  return (
    <div className="stack">
      <p className="muted">
        Yangi buyurtma kelganda va AI suhbatni sizga topshirganda sizga shu yerdan xabar boradi.
      </p>

      <section className="stack" aria-label="Telegram">
        <h4>Telegram</h4>
        {!s.botConfigured && <p role="alert" className="error">Serverda Telegram bot sozlanmagan (TELEGRAM_BOT_TOKEN).</p>}
        {s.telegramConnected ? (
          <p>
            ✅ Ulangan.{' '}
            {isOwner && (
              <>
                <button className="link" onClick={() => disconnect()}>Uzish</button>{' · '}
                <button className="link" disabled={testState.isLoading} onClick={() => sendTest()}>Sinov xabarini yuborish</button>
              </>
            )}
          </p>
        ) : (
          <div className="stack">
            <p>Hali ulanmagan: bildirishnomalar kelmaydi.</p>
            {isOwner && (
              <button
                disabled={linkState.isLoading || !s.canLink}
                onClick={async () => {
                  const r = await getLink();
                  if ('data' in r && r.data) window.open(r.data.url, '_blank', 'noopener');
                }}
              >
                Telegramni ulash
              </button>
            )}
            {!s.canLink && <p className="muted small">Serverda bot nomi sozlanmagan (TELEGRAM_BOT_USERNAME).</p>}
            {linkState.data && (
              <p className="small">
                Telegram ochilmadimi? <a href={linkState.data.url} target="_blank" rel="noopener noreferrer">Havolani bosing</a> va “Start” tugmasini bosing. Havola 15 daqiqa amal qiladi. Ulangandan keyin bu sahifani yangilang.
              </p>
            )}
            {linkState.isError && <p role="alert" className="error">{errorText(linkState.error)}</p>}
          </div>
        )}
        {testState.isSuccess && <p className="small">Sinov xabari navbatga qo‘yildi, bir necha soniyada Telegramga keladi.</p>}
        {testState.isError && <p role="alert" className="error">{errorText(testState.error)}</p>}
      </section>

      <section className="stack" aria-label="Xabar usuli">
        <h4>Qanday xabar berilsin</h4>
        <label>
          Usul
          <select
            value={s.channel}
            disabled={!isOwner || patching.isLoading}
            onChange={(e) => patch({ channel: e.target.value as 'telegram' | 'call' })}
          >
            <option value="telegram">Telegram xabari</option>
            <option value="call">Telefon qo‘ng‘irog‘i (tez orada)</option>
          </select>
        </label>
        {s.channel === 'call' && (
          <p className="muted small">Qo‘ng‘iroq hali ishlamaydi: hozircha xabar Telegramga yuboriladi, shuning uchun buyurtma yo‘qolmaydi.</p>
        )}
        <label>
          Telefon raqamingiz
          <div className="composer-row">
            <input value={phone} disabled={!isOwner} placeholder="+998 90 123 45 67" onChange={(e) => setPhone(e.target.value)} />
            <button disabled={!isOwner || patching.isLoading || phone.trim() === (s.phone ?? '')} onClick={() => patch({ phone: phone.trim() || null })}>
              Saqlash
            </button>
          </div>
        </label>
        {patching.isError && <p role="alert" className="error">{errorText(patching.error)}</p>}
      </section>

      <section aria-label="Tarix">
        <h4>So‘nggi xabarlar</h4>
        {history.data?.items.length === 0 && <p className="muted small">Hali xabar yuborilmagan.</p>}
        <ul className="issues">
          {history.data?.items.map((n) => (
            <li key={n.id}>
              <span className="muted">{new Date(n.createdAt).toLocaleString('uz-UZ', { dateStyle: 'short', timeStyle: 'short' })}</span>{' '}
              {KIND[n.kind] ?? n.kind}:{' '}
              <strong className={n.status === 'failed' ? 'error' : ''}>{STATUS[n.status] ?? n.status}</strong>
              {n.status === 'failed' && n.lastError && <span className="muted"> ({n.lastError})</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

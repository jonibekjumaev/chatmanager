'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { fromServer, normalize, validate } from '@/features/agent/agentConfig';
import { useGetAgentConfigQuery, useGetNotifySettingsQuery, useSaveAgentConfigMutation, useTelegramLinkMutation } from '@/features/agent/agentApi';
import { ImportWizard } from '@/features/products/ImportWizard';
import { errorText } from '@/store/baseApi';
import { useGetOnboardingQuery, useSetDismissedMutation, type StepKey } from './onboardingApi';

const TITLES: Record<StepKey, string> = {
  owner_telegram: '1. Telegram’ingizni ulang',
  business: '2. Telegram Business’ni ulang',
  catalog: '3. Mahsulotlarni yuklang',
  agent: '4. AI’ga qisqa ko‘rsatma bering',
};

/**
 * First-run checklist. Every step can be skipped and done later from its own page
 * (Bildirishnomalar, Mahsulotlar, AI sozlamalari); "done" is read from the data, not stored here.
 */
export function SetupPage() {
  // The Telegram steps finish in another app: look again every few seconds.
  const q = useGetOnboardingQuery(undefined, { pollingInterval: 4000 });
  const [setDismissed] = useSetDismissedMutation();
  const [open, setOpen] = useState<StepKey | null>(null);
  const data = q.data;
  const firstTodo = data?.steps.find((s) => !s.done)?.key ?? null;
  const shown = open ?? firstTodo;
  const doneCount = data?.steps.filter((s) => s.done).length ?? 0;

  return (
    <div className="page">
      <header className="pane-head">
        <h2>Do‘konni sozlash</h2>
        {data && <span className="muted small">{doneCount} / {data.steps.length} bajarildi</span>}
      </header>
      <div className="page-body">
        {q.isLoading && <p className="muted">Yuklanmoqda…</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{errorText(q.error)}</p>
            <button onClick={() => q.refetch()}>Qayta urinish</button>
          </div>
        )}
        {data?.complete && (
          <p role="status" className="ok">
            ✅ Hammasi tayyor. Mijoz yozsa, AI javob beradi. <Link href="/inbox">Suhbatlarga o‘tish</Link>
          </p>
        )}
        {data && (
          <ol className="setup-steps">
            {data.steps.map((s) => (
              <li key={s.key} className={`setup-step${s.done ? ' done' : ''}`}>
                <button className="setup-head" aria-expanded={shown === s.key} onClick={() => setOpen(shown === s.key ? null : s.key)}>
                  <span aria-hidden>{s.done ? '✅' : '○'}</span> {TITLES[s.key]}
                  {s.done && <span className="muted small"> · tayyor</span>}
                </button>
                {shown === s.key && (
                  <div className="setup-body">
                    {s.key === 'owner_telegram' && <OwnerTelegram done={s.done} />}
                    {s.key === 'business' && <Business done={s.done} ownerLinked={data.steps[0]!.done} botUsername={data.botUsername} />}
                    {s.key === 'catalog' && <Catalog done={s.done} />}
                    {s.key === 'agent' && <Agent />}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {data && !data.complete && (
          <p className="small">
            <button className="link" onClick={() => setDismissed(!data.dismissed)}>
              {data.dismissed ? 'Eslatma kartasini qaytarish' : 'Keyinroq sozlayman'}
            </button>
            <span className="muted"> · Har bir qadamni keyin ham o‘zgartirish mumkin.</span>
          </p>
        )}
      </div>
    </div>
  );
}

function OwnerTelegram({ done }: { done: boolean }) {
  const settings = useGetNotifySettingsQuery();
  const [getLink, link] = useTelegramLinkMutation();
  if (done) return <p>Telegram ulangan. Yangi buyurtma va operator kerak bo‘lgan holatlar haqida xabar shu yerga keladi. O‘zgartirish: <Link href="/agent">AI sozlamalari → Bildirishnomalar</Link>.</p>;
  return (
    <div className="stack">
      <p>Yangi buyurtma kelganda bot sizga Telegram’da xabar yuboradi. Buning uchun botni o‘z Telegram akkauntingiz bilan bir marta ulang.</p>
      {settings.data && !settings.data.botConfigured && <p role="alert" className="error">Serverda Telegram bot sozlanmagan.</p>}
      <button disabled={link.isLoading} onClick={() => getLink()}>Ulash havolasini olish</button>
      {link.isError && <p role="alert" className="error">{errorText(link.error)}</p>}
      {link.data && (
        <p>
          <a className="btn" href={link.data.url} target="_blank" rel="noreferrer">Telegram’da ochish</a>{' '}
          <span className="muted small">Botda “Start” tugmasini bosing. Bu sahifa o‘zi yangilanadi.</span>
        </p>
      )}
    </div>
  );
}

/** A screenshot that is simply left out until the file exists in public/setup. */
function Shot({ src, alt }: { src: string; alt: string }) {
  const [ok, setOk] = useState(true);
  // eslint-disable-next-line @next/next/no-img-element
  return ok ? <img className="setup-shot" src={src} alt={alt} onError={() => setOk(false)} /> : null;
}

function Business({ done, ownerLinked, botUsername }: { done: boolean; ownerLinked: boolean; botUsername: string | null }) {
  if (done) return <p>Telegram Business ulangan. Mijozlar yozsa, AI javob beradi.</p>;
  if (!ownerLinked) return <p className="muted">Avval 1-qadamni bajaring: bot sizning Telegram akkauntingizni tanishi kerak.</p>;
  const bot = botUsername ? `@${botUsername}` : 'bizning bot';
  return (
    <div className="stack">
      <p className="muted small">Telegram Business uchun Telegram Premium kerak. Shu akkaunt do‘konning mijozlar bilan yozishadigan akkaunti bo‘lishi kerak.</p>
      <ol className="setup-list">
        <li>
          Telegram’ni oching: <strong>Sozlamalar</strong> (Settings) → <strong>Telegram Business</strong> → <strong>Chatbotlar</strong> (Chatbots).
          <Shot src="/setup/business-1.png" alt="Telegram sozlamalari: Telegram Business" />
        </li>
        <li>
          Qidiruvga <strong>{bot}</strong> deb yozing va botni tanlang.
          <Shot src="/setup/business-2.png" alt="Chatbotlar: botni tanlash" />
        </li>
        <li>
          Pastda <strong>“Xabarlarga javob berish”</strong> (Reply to messages) ruxsatini yoqing. Boshqa ruxsatlar kerak emas.
          <Shot src="/setup/business-3.png" alt="Botga javob berish ruxsati" />
        </li>
        <li>
          Qaysi chatlarga ruxsat berishni tanlang (odatda “Barcha shaxsiy chatlar”), so‘ng <strong>Qo‘shish</strong> (Add) tugmasini bosing.
        </li>
      </ol>
      <p className="small">Ulangach bot sizga Telegram’da “Telegram Business ulandi ✅” deb yozadi va bu qadam o‘zi tayyor bo‘ladi.</p>
    </div>
  );
}

function Catalog({ done }: { done: boolean }) {
  const [importing, setImporting] = useState(false);
  return (
    <div className="stack">
      <p>{done ? 'Mahsulotlar yuklangan.' : 'AI mijozga faqat sizning mahsulotlaringiz va narxlaringiz bo‘yicha javob beradi. Excel yoki CSV fayl yuklang (nom va narx kamida).'}</p>
      <div className="row-actions">
        <button onClick={() => setImporting(true)}>{done ? 'Yana yuklash' : 'Fayl yuklash'}</button>
        <Link href="/products">Mahsulotlar sahifasi</Link>
      </div>
      {importing && <ImportWizard onClose={() => setImporting(false)} />}
    </div>
  );
}

function Agent() {
  const q = useGetAgentConfigQuery();
  const [save, saving] = useSaveAgentConfigMutation();
  const cfg = fromServer(q.data);
  const [tone, setTone] = useState<string | null>(null);
  const [rules, setRules] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (q.isLoading) return <p className="muted">Yuklanmoqda…</p>;
  if (q.isError && !q.data) return <p role="alert" className="error">{errorText(q.error)}</p>;

  async function submit() {
    setError(null);
    const next = normalize({
      ...cfg,
      tone: tone ?? cfg.tone,
      rules: (rules ?? cfg.rules.join('\n')).split('\n'),
    });
    const invalid = validate(next);
    if (invalid) return setError(invalid);
    const r = await save(next);
    if ('error' in r) return setError(errorText(r.error));
    setSaved(true);
  }

  return (
    <div className="stack">
      <p>AI qanday gaplashsin va nimalarga e’tibor bersin. Bu keyin AI sozlamalarida to‘liq o‘zgartiriladi.</p>
      <label>
        Muloqot uslubi
        <input value={tone ?? cfg.tone ?? ''} onChange={(e) => setTone(e.target.value)} placeholder="masalan: samimiy, qisqa, “siz” deb murojaat qiling" maxLength={200} />
      </label>
      <label>
        Qoidalar (har qator bitta qoida)
        <textarea rows={5} value={rules ?? cfg.rules.join('\n')} onChange={(e) => setRules(e.target.value)} placeholder={'Buyurtma uchun 1 kun oldin xabar bering\nYetkazib berish faqat Termiz bo‘ylab'} />
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      {saved && <p role="status">Saqlandi ✅</p>}
      <div className="row-actions">
        <button disabled={saving.isLoading} onClick={submit}>Saqlash</button>
        <Link href="/agent">To‘liq sozlamalar</Link>
      </div>
    </div>
  );
}

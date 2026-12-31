'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { fromServer, normalize, validate } from '@/features/agent/agentConfig';
import { useGetAgentConfigQuery, useGetNotifySettingsQuery, useSaveAgentConfigMutation, useTelegramLinkMutation } from '@/features/agent/agentApi';
import { ImportWizard } from '@/features/products/ImportWizard';
import { useT } from '@/i18n';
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
  const t = useT();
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
        <h2>{t('Do‘konni sozlash')}</h2>
        {data && <span className="muted small">{t('{a} / {b} bajarildi', { a: doneCount, b: data.steps.length })}</span>}
      </header>
      <div className="page-body">
        {q.isLoading && <p className="muted">{t('Yuklanmoqda…')}</p>}
        {q.isError && (
          <div>
            <p role="alert" className="error">{t(errorText(q.error))}</p>
            <button onClick={() => q.refetch()}>{t('Qayta urinish')}</button>
          </div>
        )}
        {data?.complete && (
          <p role="status" className="ok">
            ✅ {t('Hammasi tayyor. Mijoz yozsa, AI javob beradi.')} <Link href="/inbox">{t('Suhbatlarga o‘tish')}</Link>
          </p>
        )}
        {data && (
          <ol className="setup-steps">
            {data.steps.map((s) => (
              <li key={s.key} className={`setup-step${s.done ? ' done' : ''}`}>
                <button className="setup-head" aria-expanded={shown === s.key} onClick={() => setOpen(shown === s.key ? null : s.key)}>
                  <span aria-hidden>{s.done ? '✅' : '○'}</span> {t(TITLES[s.key])}
                  {s.done && <span className="muted small"> · {t('tayyor')}</span>}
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
              {data.dismissed ? t('Eslatma kartasini qaytarish') : t('Keyinroq sozlayman')}
            </button>
            <span className="muted"> · {t('Har bir qadamni keyin ham o‘zgartirish mumkin.')}</span>
          </p>
        )}
      </div>
    </div>
  );
}

function OwnerTelegram({ done }: { done: boolean }) {
  const t = useT();
  const settings = useGetNotifySettingsQuery();
  const [getLink, link] = useTelegramLinkMutation();
  if (done) return <p>{t('Telegram ulangan. Yangi buyurtma va operator kerak bo‘lgan holatlar haqida xabar shu yerga keladi. O‘zgartirish:')} <Link href="/agent">{t('AI sozlamalari → Bildirishnomalar')}</Link>.</p>;
  return (
    <div className="stack">
      <p>{t('Yangi buyurtma kelganda bot sizga Telegram’da xabar yuboradi. Buning uchun botni o‘z Telegram akkauntingiz bilan bir marta ulang.')}</p>
      {settings.data && !settings.data.botConfigured && <p role="alert" className="error">{t('Serverda Telegram bot sozlanmagan.')}</p>}
      <button disabled={link.isLoading} onClick={() => getLink()}>{t('Ulash havolasini olish')}</button>
      {link.isError && <p role="alert" className="error">{t(errorText(link.error))}</p>}
      {link.data && (
        <p>
          <a className="btn" href={link.data.url} target="_blank" rel="noreferrer">{t('Telegram’da ochish')}</a>{' '}
          <span className="muted small">{t('Botda “Start” tugmasini bosing. Bu sahifa o‘zi yangilanadi.')}</span>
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
  const t = useT();
  if (done) return <p>{t('Telegram Business ulangan. Mijozlar yozsa, AI javob beradi.')}</p>;
  if (!ownerLinked) return <p className="muted">{t('Avval 1-qadamni bajaring: bot sizning Telegram akkauntingizni tanishi kerak.')}</p>;
  const bot = botUsername ? `@${botUsername}` : t('bizning bot');
  // the bot name stays bold: split the translated sentence around its {bot} placeholder
  const sentenceBot = t('Qidiruvga {bot} deb yozing va botni tanlang.').split('{bot}');
  return (
    <div className="stack">
      <p className="muted small">{t('Telegram Business uchun Telegram Premium kerak. Shu akkaunt do‘konning mijozlar bilan yozishadigan akkaunti bo‘lishi kerak.')}</p>
      <ol className="setup-list">
        <li>
          {t('Telegram’ni oching:')} <strong>{t('Sozlamalar')}</strong> (Settings) → <strong>Telegram Business</strong> → <strong>{t('Chatbotlar')}</strong> (Chatbots).
          <Shot src="/setup/business-1.png" alt={t('Telegram sozlamalari: Telegram Business')} />
        </li>
        <li>
          {sentenceBot[0]}<strong>{bot}</strong>{sentenceBot[1]}
          <Shot src="/setup/business-2.png" alt={t('Chatbotlar: botni tanlash')} />
        </li>
        <li>
          {t('Pastda')} <strong>{t('“Xabarlarga javob berish”')}</strong> (Reply to messages) {t('ruxsatini yoqing. Boshqa ruxsatlar kerak emas.')}
          <Shot src="/setup/business-3.png" alt={t('Botga javob berish ruxsati')} />
        </li>
        <li>
          {t('Qaysi chatlarga ruxsat berishni tanlang (odatda “Barcha shaxsiy chatlar”), so‘ng')} <strong>{t('Qo‘shish')}</strong> (Add) {t('tugmasini bosing.')}
        </li>
      </ol>
      <p className="small">{t('Ulangach bot sizga Telegram’da “Telegram Business ulandi ✅” deb yozadi va bu qadam o‘zi tayyor bo‘ladi.')}</p>
    </div>
  );
}

function Catalog({ done }: { done: boolean }) {
  const t = useT();
  const [importing, setImporting] = useState(false);
  return (
    <div className="stack">
      <p>{done ? t('Mahsulotlar yuklangan.') : t('AI mijozga faqat sizning mahsulotlaringiz va narxlaringiz bo‘yicha javob beradi. Excel yoki CSV fayl yuklang (nom va narx kamida).')}</p>
      <div className="row-actions">
        <button onClick={() => setImporting(true)}>{done ? t('Yana yuklash') : t('Fayl yuklash')}</button>
        <Link href="/products">{t('Mahsulotlar sahifasi')}</Link>
      </div>
      {importing && <ImportWizard onClose={() => setImporting(false)} />}
    </div>
  );
}

function Agent() {
  const t = useT();
  const q = useGetAgentConfigQuery();
  const [save, saving] = useSaveAgentConfigMutation();
  const cfg = fromServer(q.data);
  const [tone, setTone] = useState<string | null>(null);
  const [rules, setRules] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (q.isLoading) return <p className="muted">{t('Yuklanmoqda…')}</p>;
  if (q.isError && !q.data) return <p role="alert" className="error">{t(errorText(q.error))}</p>;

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
      <p>{t('AI qanday gaplashsin va nimalarga e’tibor bersin. Bu keyin AI sozlamalarida to‘liq o‘zgartiriladi.')}</p>
      <label>
        {t('Muloqot uslubi')}
        <input value={tone ?? cfg.tone ?? ''} onChange={(e) => setTone(e.target.value)} placeholder={t('masalan: samimiy, qisqa, “siz” deb murojaat qiling')} maxLength={200} />
      </label>
      <label>
        {t('Qoidalar (har qator bitta qoida)')}
        <textarea rows={5} value={rules ?? cfg.rules.join('\n')} onChange={(e) => setRules(e.target.value)} placeholder={`${t('Buyurtma uchun 1 kun oldin xabar bering')}\n${t('Yetkazib berish faqat Termiz bo‘ylab')}`} />
      </label>
      {error && <p role="alert" className="error">{t(error)}</p>}
      {saved && <p role="status">{t('Saqlandi ✅')}</p>}
      <div className="row-actions">
        <button disabled={saving.isLoading} onClick={submit}>{t('Saqlash')}</button>
        <Link href="/agent">{t('To‘liq sozlamalar')}</Link>
      </div>
    </div>
  );
}

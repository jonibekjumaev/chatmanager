'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AgentConfig, AgentConfigInput } from '@/lib/types';
import { errorText, type QueryError } from '@/store/baseApi';
import { useAppSelector } from '@/store';
import { AgentForm } from './AgentForm';
import { emptyConfig, fromServer, isDirty, normalize, validate } from './agentConfig';
import { useGetAgentConfigQuery, useSaveAgentConfigMutation } from './agentApi';
import { NotifySettings } from './NotifySettings';
import { Playground } from './Playground';
import { UsageBar } from './UsageBar';

type Tab = 'rules' | 'try' | 'notify';
const TABS: { id: Tab; label: string }[] = [
  { id: 'rules', label: 'Sozlamalar' },
  { id: 'try', label: 'Sinab ko‘rish' },
  { id: 'notify', label: 'Bildirishnomalar' },
];

export function AgentPage() {
  const isOwner = useAppSelector((s) => s.auth.user?.role === 'owner');
  const q = useGetAgentConfigQuery();
  const [save, saving] = useSaveAgentConfigMutation();
  const [tab, setTab] = useState<Tab>('rules');

  // The save response is the freshest truth; the refetch that follows can only catch up with it.
  const [justSavedConfig, setJustSavedConfig] = useState<AgentConfig | null>(null);
  const current = justSavedConfig && (!q.data || justSavedConfig.version >= q.data.version) ? justSavedConfig : q.data;
  const noConfigYet = (q.error as QueryError | undefined)?.status === 404 && !justSavedConfig;
  const saved = useMemo(() => fromServer(current), [current]);
  const [draft, setDraft] = useState<AgentConfigInput>(emptyConfig);
  const [loadedVersion, setLoadedVersion] = useState<number | 'none' | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  // Fill the form once the server answered (and again after a save changes the version).
  useEffect(() => {
    if (current && loadedVersion !== current.version) {
      setDraft(fromServer(current));
      setLoadedVersion(current.version);
    } else if (noConfigYet && loadedVersion === null) {
      setLoadedVersion('none');
    }
  }, [current, noConfigYet, loadedVersion]);

  const dirty = isDirty(draft, saved);

  async function submit() {
    const err = validate(draft);
    setFormError(err);
    setJustSaved(false);
    if (err) return;
    const r = await save(normalize(draft));
    if ('error' in r) setFormError(errorText(r.error));
    else {
      setJustSavedConfig(r.data);
      setJustSaved(true);
    }
  }

  if (q.isLoading) return <p className="center-note">Yuklanmoqda…</p>;
  if (q.isError && !noConfigYet) {
    return (
      <div className="pad">
        <p role="alert" className="error">{errorText(q.error)}</p>
        <button onClick={() => q.refetch()}>Qayta urinish</button>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="pane-head">
        <h2>AI sozlamalari</h2>
        {current && <span className="muted small">versiya {current.version}</span>}
      </header>
      <div className="page-body">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === 'rules' && dirty && ' •'}
            </button>
          ))}
        </div>

        {tab === 'rules' && (
          <div className="stack">
            <UsageBar />
            {noConfigYet && <p className="muted">Hali sozlanmagan. Do‘kon nomini kiriting va saqlang, shunda AI ishlay oladi.</p>}
            {!isOwner && <p className="muted small">Sozlamalarni faqat do‘kon egasi o‘zgartira oladi.</p>}
            {dirty && isOwner && (
              <p role="status" className="muted small">
                Saqlanmagan o‘zgarishlar bor. Mijozlarga hali <strong>eski</strong> sozlama ko‘rinadi.{' '}
                <button className="link" onClick={() => setTab('try')}>Avval Sinab ko‘ring</button>, so‘ng saqlang.
              </p>
            )}
            <AgentForm value={draft} onChange={(v) => { setDraft(v); setJustSaved(false); }} readOnly={!isOwner} />
            {formError && <p role="alert" className="error">{formError}</p>}
            {isOwner && (
              <div className="form-actions">
                {justSaved && !dirty && <span className="small" role="status">Saqlandi ✓</span>}
                <button disabled={saving.isLoading || (!dirty && !noConfigYet)} onClick={submit}>
                  {saving.isLoading ? 'Saqlanmoqda…' : 'Saqlash'}
                </button>
              </div>
            )}
          </div>
        )}
        {tab === 'try' && isOwner && <Playground draft={draft} hasSaved={Boolean(current)} dirty={dirty} />}
        {tab === 'try' && !isOwner && <p className="muted">Sinab ko‘rishni faqat do‘kon egasi ishlata oladi.</p>}
        {tab === 'notify' && <NotifySettings />}
      </div>
    </div>
  );
}

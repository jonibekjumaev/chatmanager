'use client';

import type { AgentConfigInput } from '@/lib/types';
import { MAX_CUSTOM } from './agentConfig';

function ListEditor({ label, hint, items, onChange, disabled }: { label: string; hint: string; items: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <p className="muted small">{hint}</p>
      <ul className="list-editor">
        {items.map((it, i) => (
          <li key={i}>
            <input
              value={it}
              maxLength={300}
              disabled={disabled}
              aria-label={`${label} ${i + 1}`}
              onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
            />
            {!disabled && (
              <button type="button" aria-label={`${label} ${i + 1} ni o‘chirish`} onClick={() => onChange(items.filter((_, j) => j !== i))}>
                ✕
              </button>
            )}
          </li>
        ))}
      </ul>
      {!disabled && (
        <button type="button" onClick={() => onChange([...items, ''])}>
          + Qo‘shish
        </button>
      )}
    </fieldset>
  );
}

export function AgentForm({ value, onChange, readOnly }: { value: AgentConfigInput; onChange: (v: AgentConfigInput) => void; readOnly: boolean }) {
  const set = <K extends keyof AgentConfigInput>(k: K, v: AgentConfigInput[K]) => onChange({ ...value, [k]: v });
  const toggleLang = (l: 'uz' | 'ru') =>
    set('languages', value.languages.includes(l) ? value.languages.filter((x) => x !== l) : [...value.languages, l]);
  const custom = value.customInstructions ?? '';

  return (
    <div className="stack">
      <label>
        Do‘kon nomi *
        <input value={value.businessName} maxLength={100} disabled={readOnly} onChange={(e) => set('businessName', e.target.value)} />
      </label>
      <label>
        Muloqot ohangi
        <input
          value={value.tone ?? ''}
          maxLength={200}
          disabled={readOnly}
          placeholder="masalan: samimiy, qisqa va hurmat bilan"
          onChange={(e) => set('tone', e.target.value)}
        />
      </label>
      <fieldset>
        <legend>Tillar</legend>
        <div className="radio-row">
          {(['uz', 'ru'] as const).map((l) => (
            <label key={l} className="inline">
              <input type="checkbox" checked={value.languages.includes(l)} disabled={readOnly} onChange={() => toggleLang(l)} />
              {l === 'uz' ? 'O‘zbekcha' : 'Ruscha'}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        Ish vaqti
        <input
          value={value.workingHours ?? ''}
          maxLength={300}
          disabled={readOnly}
          placeholder="masalan: har kuni 9:00–21:00"
          onChange={(e) => set('workingHours', e.target.value)}
        />
      </label>
      <ListEditor
        label="Qoidalar"
        hint="AI doim rioya qiladigan qoidalar. Masalan: “Narxni faqat katalogdagidek ayting”."
        items={value.rules}
        disabled={readOnly}
        onChange={(v) => set('rules', v)}
      />
      <ListEditor
        label="Operatorga o‘tkazish shartlari"
        hint="Qachon AI suhbatni sizga topshirsin. Masalan: “Mijoz shikoyat qilsa”, “Ulgurji narx so‘rasa”."
        items={value.handoffConditions}
        disabled={readOnly}
        onChange={(v) => set('handoffConditions', v)}
      />
      <label>
        Qo‘shimcha ko‘rsatma
        <textarea
          rows={4}
          value={custom}
          disabled={readOnly}
          maxLength={MAX_CUSTOM}
          onChange={(e) => set('customInstructions', e.target.value)}
        />
        <span className="muted small">
          {custom.length}/{MAX_CUSTOM}. Tizim qoidalari (xavfsizlik, buyurtma olish tartibi) bundan ustun turadi.
        </span>
      </label>
    </div>
  );
}

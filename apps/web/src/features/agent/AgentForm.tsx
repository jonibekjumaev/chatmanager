'use client';

import type { AgentConfigInput } from '@/lib/types';
import { AUTO_RETURN_MAX, AUTO_RETURN_MIN, MAX_SCRIPT } from './agentConfig';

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
  const script = value.script ?? '';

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
      <fieldset className="stack">
        <legend>Suhbatni AI ga qaytarish</legend>
        <label className="check">
          <input
            type="checkbox"
            checked={value.autoReturnMinutes !== null && value.autoReturnMinutes !== undefined}
            disabled={readOnly}
            onChange={(e) => set('autoReturnMinutes', e.target.checked ? 30 : null)}
          />
          Operator javob bergandan keyin jim qolsa, suhbat avtomatik AI ga qaytsin
        </label>
        {value.autoReturnMinutes !== null && value.autoReturnMinutes !== undefined && (
          <label>
            Necha daqiqa jim turgandan keyin (5–1440)
            <input
              type="number"
              min={AUTO_RETURN_MIN}
              max={AUTO_RETURN_MAX}
              value={Number.isNaN(value.autoReturnMinutes) ? '' : value.autoReturnMinutes}
              disabled={readOnly}
              onChange={(e) => set('autoReturnMinutes', e.target.value === '' ? NaN : Number(e.target.value))}
            />
          </label>
        )}
        <span className="muted small">
          Mijoz yozgan va hech kim javob bermagan xabarga AI shu payt javob beradi. “Pauza” holatidagi suhbatlarga tegilmaydi.
        </span>
      </fieldset>
      <ListEditor
        label="Nima demaslik"
        hint="AI hech qachon aytmasligi yoki va’da bermasligi kerak bo‘lgan narsalar. Masalan: “Chegirma va’da qilma”, “Raqobatchilarni tilga olma”."
        items={value.forbidden}
        disabled={readOnly}
        onChange={(v) => set('forbidden', v)}
      />
      <label>
        Do‘kon script’i
        <textarea
          rows={14}
          value={script}
          disabled={readOnly}
          maxLength={MAX_SCRIPT}
          placeholder={SCRIPT_EXAMPLE}
          onChange={(e) => set('script', e.target.value)}
        />
        <span className="muted small">
          {script.length}/{MAX_SCRIPT}. Do‘koningiz qanday gaplashishi, nima deyishi va tipik savollarga qanday javob berishi. AI faqat shu script, mahsulotlar va bilim bazasi bo‘yicha javob beradi.
          Tizim qoidalari (halollik, narx faqat katalogdan, xavfsizlik) script’dan ustun turadi, script ularni o‘zgartira olmaydi.
        </span>
        {!readOnly && script.trim() === '' && (
          <button type="button" className="link" onClick={() => set('script', SCRIPT_EXAMPLE)}>
            Namunani qo‘yish
          </button>
        )}
      </label>
    </div>
  );
}

const SCRIPT_EXAMPLE = `Biz Termizdagi kichik tort do‘konimiz. Mijozlar bilan do‘stona, “siz” deb gaplashamiz.

Salomlashish: “Assalomu alaykum! Qanday yordam bera olaman?” (qisqa, mijoz so‘ramaguncha o‘zingizni tanishtirmang).

Tort buyurtmasi: kamida 1 kun oldin aytilishi kerak. Mijoz sana, necha kishilik va qanday tort kerakligini aytsa, buyurtmani qabul qiling.

Yetkazib berish: faqat Termiz shahri ichida.

Narx so‘ralsa: faqat katalogdagi narxni ayting. Chegirma haqida so‘rasalar, egasiga o‘tkazing.`;

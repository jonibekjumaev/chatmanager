'use client';

import { useState } from 'react';
import { Modal } from '@/features/ui/Modal';
import { IMPORT_FIELDS, type ImportField, type ImportPreview, type ImportResult } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { useCommitImportMutation, useSetImportMappingMutation, useUploadImportMutation } from './productsApi';

export const FIELD_LABEL: Record<ImportField, string> = {
  name: 'Nomi *',
  sku: 'Kod (SKU)',
  category: 'Kategoriya',
  price: 'Narx',
  description: 'Tavsif',
  sizes: 'O‘lchamlar',
  ingredients: 'Tarkibi',
  allergens: 'Allergenlar',
  tags: 'Teglar',
  images: 'Rasmlar',
  available: 'Sotuvda bor',
};
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Three steps, and nothing reaches the catalog before the last one:
 * 1) upload and look at the preview, 2) fix the column mapping if it was guessed wrong, 3) confirm.
 */
export function ImportWizard({ onClose }: { onClose: () => void }) {
  const [upload, uploading] = useUploadImportMutation();
  const [setMapping, mapping] = useSetImportMappingMutation();
  const [commit, committing] = useCommitImportMutation();

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [draftMap, setDraftMap] = useState<ImportPreview['mapping'] | null>(null);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [missing, setMissing] = useState<'keep' | 'unavailable'>('keep');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError('Fayl 5 MB dan katta. Uni bo‘lib yuboring.');
    const r = await upload(file);
    if ('error' in r) return setError(errorText(r.error));
    setPreview(r.data);
    setDraftMap(r.data.mapping);
  }

  async function applyMapping() {
    if (!preview || !draftMap) return;
    setError(null);
    const r = await setMapping({ id: preview.id, mapping: draftMap });
    if ('error' in r) return setError(errorText(r.error));
    setPreview(r.data);
    setDraftMap(r.data.mapping);
  }

  async function confirm() {
    if (!preview) return;
    setError(null);
    const r = await commit({ id: preview.id, skipInvalid, missing });
    if ('error' in r) return setError(errorText(r.error));
    setResult(r.data);
  }

  const mappingChanged = preview && draftMap && IMPORT_FIELDS.some((f) => draftMap[f] !== preview.mapping[f]);
  const blocked = !preview || preview.missingRequired.length > 0 || preview.validRows === 0 || (preview.invalidRows > 0 && !skipInvalid) || Boolean(mappingChanged);

  return (
    <Modal title="Mahsulotlarni import qilish" onClose={onClose} wide>
      {result ? (
        <Done result={result} onClose={onClose} />
      ) : !preview ? (
        <div className="stack">
          <p>
            Excel (.xlsx) yoki CSV fayl tanlang. Birinchi qator ustun nomlari bo‘lishi kerak (masalan: Nomi, Narx, Kategoriya). Fayl
            avval faqat ko‘rib chiqiladi, <strong>katalog o‘zgarmaydi</strong>.
          </p>
          <input
            type="file"
            aria-label="Fayl"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={uploading.isLoading}
            onChange={(e) => pick(e.target.files?.[0])}
          />
          {uploading.isLoading && <p className="muted">Fayl o‘qilmoqda…</p>}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="stack">
          <p>
            <strong>{preview.filename}</strong>
          </p>
          <ul className="stats">
            <Stat label="Qatorlar" value={preview.totalRows} />
            <Stat label="To‘g‘ri" value={preview.validRows} />
            <Stat label="Xato" value={preview.invalidRows} bad={preview.invalidRows > 0} />
            <Stat label="Yangi" value={preview.willCreate} />
            <Stat label="Yangilanadi" value={preview.willUpdate} />
          </ul>

          <section aria-label="Ustunlar moslashtirilishi">
            <h4>Ustunlar</h4>
            <p className="muted small">Har bir maydon faylning qaysi ustunidan olinishini tekshiring.</p>
            <div className="map-grid">
              {IMPORT_FIELDS.map((f) => (
                <label key={f}>
                  {FIELD_LABEL[f]}
                  <select
                    value={draftMap?.[f] ?? ''}
                    onChange={(e) => setDraftMap({ ...draftMap!, [f]: e.target.value === '' ? null : Number(e.target.value) })}
                  >
                    <option value="">— ishlatilmaydi —</option>
                    {preview.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `(${i + 1}-ustun)`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            {mappingChanged && (
              <button disabled={mapping.isLoading} onClick={applyMapping}>
                {mapping.isLoading ? 'Qo‘llanmoqda…' : 'Moslashtirishni qo‘llash'}
              </button>
            )}
            {preview.missingRequired.length > 0 && (
              <p role="alert" className="error">
                “Nomi” ustunini tanlang.
              </p>
            )}
          </section>

          {preview.errors.length > 0 && (
            <Issues title={`Xatolar (${preview.invalidRows} qator)`} issues={preview.errors} kind="error" />
          )}
          {preview.warnings.length > 0 && (
            <Issues title={`Ogohlantirishlar (${preview.warningRows} qator)`} issues={preview.warnings} kind="warning" />
          )}

          {preview.sample.length > 0 && (
            <section aria-label="Namuna">
              <h4>Namuna (birinchi {preview.sample.length} ta to‘g‘ri qator)</h4>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Qator</th>
                      <th>Nomi</th>
                      <th>Kategoriya</th>
                      <th>Narx</th>
                      <th>Allergenlar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.map((s) => (
                      <tr key={String(s.row)}>
                        <td>{String(s.row)}</td>
                        <td>{String(s.name ?? '')}</td>
                        <td>{String(s.category ?? '—')}</td>
                        <td>{s.price == null ? '—' : String(s.price)}</td>
                        <td>{s.allergens == null ? 'noma’lum' : (s.allergens as string[]).length === 0 ? 'yo‘q' : (s.allergens as string[]).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section aria-label="Tasdiqlash" className="stack">
            {preview.invalidRows > 0 && (
              <label className="inline">
                <input type="checkbox" checked={skipInvalid} onChange={(e) => setSkipInvalid(e.target.checked)} />
                Xatoli qatorlarni o‘tkazib yuborib, qolganini import qilish
              </label>
            )}
            <label className="inline">
              <input type="checkbox" checked={missing === 'unavailable'} onChange={(e) => setMissing(e.target.checked ? 'unavailable' : 'keep')} />
              Faylda yo‘q mahsulotlarni “sotuvda yo‘q” qilish
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="form-actions">
              <button onClick={onClose}>Bekor qilish</button>
              <button disabled={blocked || committing.isLoading} onClick={confirm}>
                {committing.isLoading ? 'Import qilinmoqda…' : `Import qilish (${preview.validRows})`}
              </button>
            </div>
            {mappingChanged && <p className="muted small">Avval ustunlar moslashtirilishini qo‘llang.</p>}
          </section>
        </div>
      )}
    </Modal>
  );
}

function Stat({ label, value, bad }: { label: string; value: number; bad?: boolean }) {
  return (
    <li className={bad ? 'bad' : ''}>
      <strong>{value}</strong>
      <span className="muted small">{label}</span>
    </li>
  );
}

function Issues({ title, issues, kind }: { title: string; issues: ImportPreview['errors']; kind: 'error' | 'warning' }) {
  return (
    <details open={kind === 'error'}>
      <summary className={kind === 'error' ? 'error' : ''}>{title}</summary>
      <ul className="issues">
        {issues.map((i, idx) => (
          <li key={idx}>
            <span className="muted">{i.row}-qator</span> {i.field && <em>{FIELD_LABEL[i.field]}: </em>}
            {i.message}
          </li>
        ))}
      </ul>
      <p className="muted small">Qator raqami Excel’dagi raqam bilan bir xil (1-qator — sarlavha).</p>
    </details>
  );
}

function Done({ result, onClose }: { result: ImportResult; onClose: () => void }) {
  return (
    <div className="stack">
      <h4>Import tugadi</h4>
      <ul className="stats">
        <Stat label="Yangi" value={result.created} />
        <Stat label="Yangilandi" value={result.updated} />
        <Stat label="O‘zgarmadi" value={result.unchanged} />
        <Stat label="O‘tkazib yuborildi" value={result.skippedInvalid} />
        <Stat label="Sotuvda yo‘q qilindi" value={result.markedUnavailable} />
      </ul>
      {result.embeddingQueued && <p className="muted small">Aqlli qidiruv yangilanmoqda, bir necha daqiqada tayyor bo‘ladi.</p>}
      <div className="form-actions">
        <button onClick={onClose}>Yopish</button>
      </div>
    </div>
  );
}

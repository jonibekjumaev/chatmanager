'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import type { AgentConfigInput, PlaygroundToolCall } from '@/lib/types';
import { errorText } from '@/store/baseApi';
import { normalize, validate } from './agentConfig';
import { usePlaygroundMutation } from './agentApi';

interface Turn {
  role: 'user' | 'assistant' | 'error';
  text: string;
  toolCalls?: PlaygroundToolCall[];
  handoff?: string | null;
}
const MAX_TURNS_SENT = 20;

/**
 * Talk to the assistant as if you were a customer. Nothing is saved, sent or counted as a lead,
 * so it is safe to try. Unsaved edits from the settings tab are used when "draft" is on.
 */
export function Playground({ draft, hasSaved, dirty }: { draft: AgentConfigInput; hasSaved: boolean; dirty: boolean }) {
  const [run, state] = usePlaygroundMutation();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [useDraft, setUseDraft] = useState(true);
  const busyRef = useRef(false);

  const draftError = validate(draft);
  // The draft is only usable when it is valid; otherwise fall back to the saved settings (if any).
  const sendDraft = useDraft && draftError === null;
  const cannotRun = !sendDraft && !hasSaved;

  async function send() {
    const msg = text.trim();
    if (!msg || busyRef.current || cannotRun) return;
    busyRef.current = true;
    const next: Turn[] = [...turns, { role: 'user', text: msg }];
    setTurns(next);
    setText('');
    const history = next
      .filter((t): t is Turn & { role: 'user' | 'assistant' } => t.role !== 'error')
      .slice(-MAX_TURNS_SENT)
      .map((t) => ({ role: t.role, text: t.text }));
    const r = await run({ messages: history, ...(sendDraft ? { config: normalize(draft) } : {}) });
    busyRef.current = false;
    if ('error' in r) {
      setTurns((t) => [...t, { role: 'error', text: errorText(r.error) }]);
    } else if (r.data.status === 'replied') {
      setTurns((t) => [...t, { role: 'assistant', text: r.data.status === 'replied' ? r.data.reply : '', toolCalls: r.data.toolCalls, handoff: r.data.handoff }]);
    } else {
      setTurns((t) => [...t, { role: 'error', text: r.data.status === 'failed' ? r.data.reason : '', toolCalls: r.data.toolCalls }]);
    }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="playground">
      <p className="muted small">
        Mijoz kabi yozing. Bu yerda hech narsa saqlanmaydi, hech kimga yuborilmaydi va buyurtma (lead) yaratilmaydi. Mahsulot qidiruvi haqiqiy
        katalogingizdan ishlaydi.
      </p>
      <label className="inline">
        <input type="checkbox" checked={useDraft} onChange={(e) => setUseDraft(e.target.checked)} />
        Saqlanmagan o‘zgarishlar bilan sinash {dirty && <span className="chip mode-human">o‘zgarish bor</span>}
      </label>
      {useDraft && draftError && hasSaved && <p className="muted small">Sozlamalar to‘liq emas ({draftError}), saqlangan variant ishlatiladi.</p>}
      {cannotRun && (
        <p role="alert" className="error small">
          Sinash uchun avval sozlamalarni to‘ldiring {draftError ? `(${draftError})` : ''}.
        </p>
      )}

      <div className="pg-log" role="log" aria-live="polite">
        {turns.length === 0 && <p className="muted">Masalan: “Assalomu alaykum, tort bormi?”</p>}
        {turns.map((t, i) => (
          <div key={i} className={`bubble ${t.role === 'user' ? 'in' : 'out'}${t.role === 'error' ? ' failed' : ''}`}>
            <span className="who small">{t.role === 'user' ? 'Mijoz' : t.role === 'assistant' ? 'AI' : 'Xatolik'}</span>
            <p>{t.text}</p>
            {t.handoff && (
              <p className="handoff small">
                ↪ Haqiqiy suhbatda AI buni operatorga topshirgan bo‘lardi: <em>{t.handoff}</em>
              </p>
            )}
            {t.toolCalls && t.toolCalls.length > 0 && <Trace calls={t.toolCalls} />}
          </div>
        ))}
        {state.isLoading && <p className="muted small typing">AI yozmoqda…</p>}
      </div>

      <div className="composer-row">
        <textarea
          rows={2}
          aria-label="Sinov xabari"
          value={text}
          maxLength={1000}
          placeholder="Mijoz nima deb yozadi?"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <button onClick={send} disabled={!text.trim() || state.isLoading || cannotRun}>
          Yuborish
        </button>
      </div>
      {turns.length > 0 && (
        <button className="link" onClick={() => setTurns([])}>
          Suhbatni tozalash
        </button>
      )}
    </div>
  );
}

const TOOL_LABEL: Record<string, string> = {
  search_products: 'Katalogdan qidirdi',
  get_product: 'Mahsulot tafsilotini oldi',
  create_lead: 'Buyurtma yaratdi (sinov: saqlanmadi)',
  handoff_to_human: 'Operatorga topshirdi (sinov)',
};

function Trace({ calls }: { calls: PlaygroundToolCall[] }) {
  return (
    <details className="trace small">
      <summary>Asboblar: {calls.length} ta chaqiruv</summary>
      <ul>
        {calls.map((c, i) => (
          <li key={i}>
            <strong>{TOOL_LABEL[c.name] ?? c.name}</strong> {c.isError && <span className="error">xato</span>}
            <pre>{JSON.stringify(c.input)}</pre>
            <pre>{c.result.length > 400 ? `${c.result.slice(0, 400)}…` : c.result}</pre>
          </li>
        ))}
      </ul>
    </details>
  );
}

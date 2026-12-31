'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ru } from './ru';

/**
 * Two languages. Uzbek is the main one: the Uzbek text IS the key, so a screen reads naturally in
 * the code and an untranslated string simply stays Uzbek. Russian comes from the table in ru.ts.
 * Placeholders look like {n} and are filled from the second argument.
 */
export type Lang = 'uz' | 'ru';
export const LANGS: { code: Lang; label: string }[] = [
  { code: 'uz', label: 'O‘zbekcha' },
  { code: 'ru', label: 'Русский' },
];
export const LANG_KEY = 'cm-lang';
export type Vars = Record<string, string | number>;

export function translate(lang: Lang, key: string, vars?: Vars): string {
  const text = (lang === 'ru' && ru[key]) || key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text;
}

export const localeOf = (lang: Lang) => (lang === 'ru' ? 'ru-RU' : 'uz-UZ');

/** The saved choice, else Uzbek. A browser set to Russian does not switch on its own: the shop chose Uzbek first. */
export function loadLang(): Lang {
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    return v === 'ru' ? 'ru' : 'uz';
  } catch {
    return 'uz';
  }
}

interface I18n {
  lang: Lang;
  setLang(l: Lang): void;
  t(key: string, vars?: Vars): string;
}
const Ctx = createContext<I18n>({ lang: 'uz', setLang: () => {}, t: (k, v) => translate('uz', k, v) });

export function I18nProvider({ children, initial }: { children: ReactNode; initial?: Lang }) {
  const [lang, setLangState] = useState<Lang>(initial ?? 'uz');
  useEffect(() => {
    // localStorage exists only in the browser: read after mount, like the session.
    if (!initial) setLangState(loadLang());
  }, [initial]);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      window.localStorage.setItem(LANG_KEY, l);
    } catch {
      /* private mode: the choice just lasts until reload */
    }
  }, []);
  const value = useMemo<I18n>(() => ({ lang, setLang, t: (k, v) => translate(lang, k, v) }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;

/** Two small buttons. */
export function LanguageSwitch({ className }: { className?: string }) {
  const { lang, setLang } = useI18n();
  return (
    <span className={className} role="group" aria-label="Til / Язык">
      {LANGS.map((l) => (
        <button key={l.code} type="button" className="link" aria-pressed={lang === l.code} disabled={lang === l.code} onClick={() => setLang(l.code)}>
          {l.code === 'uz' ? 'O‘z' : 'Рус'}
        </button>
      ))}
    </span>
  );
}

import { read, save, usePreference } from "./store";

export type Lang = "vi" | "en";

export function getLang(): Lang {
  return read("lang") === "vi" ? "vi" : "en";
}

export function applyLang(): Lang {
  const lang = getLang();
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
  }
  return lang;
}

export function setLang(next: Lang) {
  save("lang", next);
  applyLang();
}

export function useLang() {
  const [raw] = usePreference("lang");
  const lang: Lang = raw === "vi" ? "vi" : "en";
  return [lang, setLang] as const;
}

/** Picks Vietnamese or English using the current saved language (for non-React helpers). */
export function tx<T>(vi: T, en: T): T {
  return getLang() === "en" ? en : vi;
}

/** Subscribes a React component to language changes and returns a translator helper. */
export function useT() {
  const [lang] = useLang();
  return <T,>(vi: T, en: T): T => (lang === "en" ? en : vi);
}

/** Subscribes a React component to language changes and returns lang, setLang, and t. */
export function useI18n() {
  const [lang, set] = useLang();
  const t = <T,>(vi: T, en: T): T => (lang === "en" ? en : vi);
  return { lang, setLang: set, t };
}

applyLang();

import { useCallback, useSyncExternalStore } from "react";

export type NewsLang = "en" | "fa";

const STORAGE_KEY = "mp-news-lang";

// Module-level cache so every component (news page, ticker, cards) shares one
// store instance and localStorage is read only once per client session.
let cached: NewsLang | null = null;
const listeners = new Set<() => void>();

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

function getSnapshot(): NewsLang {
  if (cached) return cached;
  if (typeof window === "undefined") return "en";
  try {
    cached = window.localStorage.getItem(STORAGE_KEY) === "fa" ? "fa" : "en";
  } catch {
    cached = "en";
  }
  return cached;
}

function getServerSnapshot(): NewsLang {
  // SSR/hydration-safe default; the client snapshot corrects after hydration.
  return "en";
}

function writeLang(value: NewsLang) {
  cached = value;
  try {
    window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* storage unavailable — the choice stays in-memory for this session */
  }
  listeners.forEach((l) => l());
}

/**
 * Shared EN/FA news language preference.
 * Persists to localStorage, shared across NewsCard / NewsTicker / NewsPage.
 */
export function useNewsLanguage() {
  const lang = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setLang = useCallback((value: NewsLang) => writeLang(value), []);
  return [lang, setLang] as const;
}

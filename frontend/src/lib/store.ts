import { useSyncExternalStore } from "react";
import { applyAppearance } from "./appearance";

/** Preferences of this browser. Losing them is harmless, so storage errors are ignored. */
const listeners = new Set<() => void>();

export const read = (key: string) => {
  try {
    return localStorage.getItem(`infraplot-${key}`) ?? "";
  } catch {
    return "";
  }
};

export function save(key: string, value: string) {
  try {
    localStorage.setItem(`infraplot-${key}`, value);
  } catch {
    // Private browsing: the choice simply is not remembered.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function usePreference(key: string) {
  const value = useSyncExternalStore(subscribe, () => read(key));
  return [value, (next: string) => save(key, next)] as const;
}

/** Global project scope is retired now that resources live inside each Project. */
export const useProjectScope = (): readonly [string, (next: string) => void] => ["", () => {}];

const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)");

export function applyTheme() {
  const theme = read("theme");
  const dark = theme ? theme === "dark" : !!systemDark?.matches;
  document.documentElement.classList.toggle("theme-dark", dark);
  applyAppearance();
  return dark;
}
systemDark?.addEventListener("change", applyTheme);

/** Spreads the new theme from the point that was clicked, where the browser can. */
export function switchTheme(theme: "light" | "dark" | "", from?: { x: number; y: number }) {
  const change = () => {
    save("theme", theme);
    applyTheme();
  };
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || still || !from) return change();
  const radius = Math.hypot(Math.max(from.x, innerWidth - from.x), Math.max(from.y, innerHeight - from.y));
  void document.startViewTransition(change).ready.then(() => {
    const circle = (size: number) => `circle(${size}px at ${from.x}px ${from.y}px)`;
    document.documentElement.animate(
      { clipPath: [circle(0), circle(radius)] },
      { duration: 420, easing: "ease-out", pseudoElement: "::view-transition-new(root)" },
    );
  });
}

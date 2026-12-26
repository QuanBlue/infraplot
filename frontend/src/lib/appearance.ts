import type { AppAppearance } from "../api/types";

export type ThemePreset = {
  id: string;
  label: string;
  swatch: string;
  light: { accent: string; onAccent: string; soft: string };
  dark: { accent: string; onAccent: string; soft: string };
};

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "monochrome",
    label: "Đơn sắc",
    swatch: "#18181b",
    light: { accent: "#18181b", onAccent: "#ffffff", soft: "#f0f0f3" },
    dark: { accent: "#f4f4f6", onAccent: "#0c0c0e", soft: "#222229" },
  },
  {
    id: "indigo",
    label: "Chàm",
    swatch: "#4f46e5",
    light: { accent: "#4f46e5", onAccent: "#ffffff", soft: "#eef2ff" },
    dark: { accent: "#818cf8", onAccent: "#0c0d1a", soft: "#23254a" },
  },
  {
    id: "cobalt",
    label: "Xanh dương",
    swatch: "#2563eb",
    light: { accent: "#2563eb", onAccent: "#ffffff", soft: "#eff6ff" },
    dark: { accent: "#60a5fa", onAccent: "#0a1224", soft: "#1c2b48" },
  },
  {
    id: "emerald",
    label: "Xanh ngọc",
    swatch: "#059669",
    light: { accent: "#059669", onAccent: "#ffffff", soft: "#ecfdf5" },
    dark: { accent: "#34d399", onAccent: "#062018", soft: "#123329" },
  },
  {
    id: "rose",
    label: "Đỏ hồng",
    swatch: "#e11d48",
    light: { accent: "#e11d48", onAccent: "#ffffff", soft: "#fff1f2" },
    dark: { accent: "#fb7185", onAccent: "#240810", soft: "#3a1822" },
  },
  {
    id: "amber",
    label: "Hổ phách",
    swatch: "#d97706",
    light: { accent: "#b45309", onAccent: "#ffffff", soft: "#fffbeb" },
    dark: { accent: "#fbbf24", onAccent: "#1f1404", soft: "#382810" },
  },
];

let current: AppAppearance = { theme_color: "monochrome", icon_version: 0 };
const listeners = new Set<() => void>();

export function getAppearance() {
  return current;
}

export function subscribeAppearance(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function resolvePalette(themeColor: string, dark: boolean) {
  const preset = THEME_PRESETS.find((item) => item.id === themeColor);
  if (preset) return dark ? preset.dark : preset.light;
  if (/^#[0-9a-f]{6}$/i.test(themeColor)) {
    return {
      accent: themeColor,
      onAccent: "#ffffff",
      soft: `color-mix(in srgb, ${themeColor} ${dark ? "18%" : "11%"}, transparent)`,
    };
  }
  return dark ? THEME_PRESETS[0]!.dark : THEME_PRESETS[0]!.light;
}

function updateFavicon(iconVersion: number, bg: string, fg: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  if (iconVersion > 0) {
    link.type = "";
    link.href = `/api/settings/icon?v=${iconVersion}`;
  } else {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="${bg}"/><path d="M10 10h12v12" fill="none" stroke="${fg}" stroke-width="2.2"/><rect x="6" y="6" width="8" height="8" rx="1.5" fill="${fg}"/><rect x="18" y="18" width="8" height="8" rx="1.5" fill="${fg}"/></svg>`;
    link.type = "image/svg+xml";
    link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
}

export function applyAppearance(next?: AppAppearance) {
  if (next) {
    current = next;
    listeners.forEach((fn) => fn());
  }
  const dark = document.documentElement.classList.contains("theme-dark");
  const palette = resolvePalette(current.theme_color, dark);
  const root = document.documentElement.style;
  root.setProperty("--color-accent", palette.accent);
  root.setProperty("--color-on-accent", palette.onAccent);
  root.setProperty("--color-accent-soft", palette.soft);
  root.setProperty("--color-chrome-primary", palette.accent);
  root.setProperty("--color-on-chrome-primary", palette.onAccent);
  const lightPalette = resolvePalette(current.theme_color, false);
  updateFavicon(current.icon_version, lightPalette.accent, lightPalette.onAccent);
}

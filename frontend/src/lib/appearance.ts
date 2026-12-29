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
    id: "slate",
    label: "Đá phiến",
    swatch: "#475569",
    light: { accent: "#475569", onAccent: "#ffffff", soft: "#f1f5f9" },
    dark: { accent: "#94a3b8", onAccent: "#0f172a", soft: "#1e293b" },
  },
  {
    id: "navy",
    label: "Xanh hải quân",
    swatch: "#1e40af",
    light: { accent: "#1e40af", onAccent: "#ffffff", soft: "#eff6ff" },
    dark: { accent: "#60a5fa", onAccent: "#0a1224", soft: "#172554" },
  },
  {
    id: "cobalt",
    label: "Xanh dương",
    swatch: "#2563eb",
    light: { accent: "#2563eb", onAccent: "#ffffff", soft: "#eff6ff" },
    dark: { accent: "#60a5fa", onAccent: "#0a1224", soft: "#1c2b48" },
  },
  {
    id: "sky",
    label: "Xanh da trời",
    swatch: "#0284c7",
    light: { accent: "#0284c7", onAccent: "#ffffff", soft: "#f0f9ff" },
    dark: { accent: "#38bdf8", onAccent: "#082032", soft: "#102d42" },
  },
  {
    id: "cyan",
    label: "Xanh lơ",
    swatch: "#0891b2",
    light: { accent: "#0891b2", onAccent: "#ffffff", soft: "#ecfeff" },
    dark: { accent: "#22d3ee", onAccent: "#062129", soft: "#11323c" },
  },
  {
    id: "teal",
    label: "Mòng két",
    swatch: "#0d9488",
    light: { accent: "#0d9488", onAccent: "#ffffff", soft: "#f0fdfa" },
    dark: { accent: "#2dd4bf", onAccent: "#04221e", soft: "#11332e" },
  },
  {
    id: "emerald",
    label: "Xanh ngọc",
    swatch: "#059669",
    light: { accent: "#059669", onAccent: "#ffffff", soft: "#ecfdf5" },
    dark: { accent: "#34d399", onAccent: "#062018", soft: "#123329" },
  },
  {
    id: "forest",
    label: "Xanh rừng",
    swatch: "#15803d",
    light: { accent: "#15803d", onAccent: "#ffffff", soft: "#f0fdf4" },
    dark: { accent: "#4ade80", onAccent: "#052010", soft: "#12311d" },
  },
  {
    id: "indigo",
    label: "Chàm",
    swatch: "#4f46e5",
    light: { accent: "#4f46e5", onAccent: "#ffffff", soft: "#eef2ff" },
    dark: { accent: "#818cf8", onAccent: "#0c0d1a", soft: "#23254a" },
  },
  {
    id: "violet",
    label: "Tím lam",
    swatch: "#7c3aed",
    light: { accent: "#7c3aed", onAccent: "#ffffff", soft: "#f5f3ff" },
    dark: { accent: "#a78bfa", onAccent: "#160c2e", soft: "#2c1e4a" },
  },
  {
    id: "purple",
    label: "Tím",
    swatch: "#9333ea",
    light: { accent: "#9333ea", onAccent: "#ffffff", soft: "#faf5ff" },
    dark: { accent: "#c084fc", onAccent: "#1c0a2e", soft: "#321c4a" },
  },
  {
    id: "fuchsia",
    label: "Hồng tím",
    swatch: "#c026d3",
    light: { accent: "#c026d3", onAccent: "#ffffff", soft: "#fdf4ff" },
    dark: { accent: "#e879f9", onAccent: "#240729", soft: "#3b1742" },
  },
  {
    id: "rose",
    label: "Đỏ hồng",
    swatch: "#e11d48",
    light: { accent: "#e11d48", onAccent: "#ffffff", soft: "#fff1f2" },
    dark: { accent: "#fb7185", onAccent: "#240810", soft: "#3a1822" },
  },
  {
    id: "crimson",
    label: "Đỏ thẫm",
    swatch: "#dc2626",
    light: { accent: "#dc2626", onAccent: "#ffffff", soft: "#fef2f2" },
    dark: { accent: "#f87171", onAccent: "#240808", soft: "#3a1818" },
  },
  {
    id: "orange",
    label: "Cam",
    swatch: "#ea580c",
    light: { accent: "#ea580c", onAccent: "#ffffff", soft: "#fff7ed" },
    dark: { accent: "#fb923c", onAccent: "#241004", soft: "#3b2110" },
  },
  {
    id: "amber",
    label: "Hổ phách",
    swatch: "#d97706",
    light: { accent: "#b45309", onAccent: "#ffffff", soft: "#fffbeb" },
    dark: { accent: "#fbbf24", onAccent: "#1f1404", soft: "#382810" },
  },
  {
    id: "bronze",
    label: "Nâu đồng",
    swatch: "#a16207",
    light: { accent: "#a16207", onAccent: "#ffffff", soft: "#fefce8" },
    dark: { accent: "#eab308", onAccent: "#1f1704", soft: "#362b0e" },
  },
];

let current: AppAppearance = {
  theme_color: "monochrome",
  icon_version: 0,
  login_tagline: "",
  login_headline: "",
  login_subheading: "",
  login_footer: "",
  login_notice: "",
  login_image_version: 0,
};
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

function updateFavicon(iconVersion: number, accent: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  if (iconVersion > 0) {
    link.type = "";
    link.href = `/api/v1/settings/icon?v=${iconVersion}`;
  } else {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="none"><rect x="6" y="6" width="6.5" height="24" rx="2" fill="#0f172a"/><path d="M16 6H23.5C27.9 6 31.5 9.6 31.5 14C31.5 18.4 27.9 22 23.5 22H16V16.2H23.2C24.5 16.2 25.5 15.2 25.5 14C25.5 12.8 24.5 11.8 23.2 11.8H16V6Z" fill="${accent}"/><rect x="16" y="25" width="6.5" height="5" rx="1.5" fill="${accent}" fill-opacity="0.58"/></svg>`;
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
  updateFavicon(current.icon_version, lightPalette.accent);
}

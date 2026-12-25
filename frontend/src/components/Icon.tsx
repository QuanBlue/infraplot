const PATHS = {
  menu: "M2.5 4.500h11M2.5 8h11M2.5 11.500h11",
  home: "M2.5 7 8 2.5 13.5 7v6.500h-11z",
  server:
    "M3 2.500h10a1 1 0 0 1 1 1V6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3.500a1 1 0 0 1 1-1zM3 9h10a1 1 0 0 1 1 1v2.500a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z",
  globe:
    "M8 2.250a5.750 5.750 0 1 0 0 11.500 5.750 5.750 0 0 0 0-11.500zM2.500 8h11M8 2.250c3.500 3.500 3.500 8 0 11.500-3.500-3.500-3.500-8 0-11.500",
  folder: "M2 4.500V13h12V5H8L6.500 3H2z",
  screen: "M3 3h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5.500 13.500h5",
  report: "M4 2h5.500L12.500 5v9H4zM6 8h4.500M6 11h4.500",
  user: "M8 8.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.500 13.500c.6-2.300 2.700-3.500 5.500-3.500s4.900 1.200 5.500 3.500",
  list: "M5.500 4h8M5.500 8h8M5.500 12h8M2.500 4h.01M2.500 8h.01M2.500 12h.01",
  gear: "M8 5.750a2.250 2.250 0 1 0 0 4.500 2.250 2.250 0 0 0 0-4.500zM8 2v2M8 12v2M2 8h2M12 8h2M3.800 3.800l1.400 1.400M10.800 10.800l1.400 1.400M12.200 3.800l-1.400 1.400M5.200 10.800l-1.400 1.400",
  search: "M7 2.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9zM10.500 10.500l3 3",
  plus: "M8 3v10M3 8h10",
  close: "M4 4l8 8M12 4l-8 8",
  down: "M4 6l4 4 4-4",
  right: "M6 4l4 4-4 4",
  up: "M8 13V3M4 7l4-4 4 4",
  lock: "M4 7h8a1 1 0 0 1 1 1v4.500a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM5.500 7V5a2.500 2.500 0 0 1 5 0v2",
  shield: "M8 2 3 4v4c0 3 2 5 5 6 3-1 5-3 5-6V4z",
  balance: "M2 8h4M6 8l6-4.500M6 8h7M6 8l6 4.500",
  zone: "M2 6V3h3M11 3h3v3M14 10v3h-3M5 13H2v-3",
  note: "M3 3h10v7l-3 3H3zM10 13v-3h3",
  undo: "M5.500 3 2.500 6l3 3M2.500 6H10a3.500 3.500 0 0 1 0 7H6",
  redo: "M10.500 3l3 3-3 3M13.500 6H6a3.500 3.500 0 0 0 0 7h4",
  warning: "M8 2.500 14 13H2zM8 6.500v3M8 11.200v.1",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 14, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className}`} aria-hidden="true" width={size} height={size} viewBox="0 0 16 16">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Two servers and the line between them. */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32" className="flex-none">
      <rect width="32" height="32" rx="6" fill="var(--color-accent)" />
      <path d="M10 10h12v12" fill="none" stroke="var(--color-on-accent)" strokeWidth="2" />
      <rect x="6" y="6" width="8" height="8" rx="1.5" fill="var(--color-on-accent)" />
      <rect x="18" y="18" width="8" height="8" rx="1.5" fill="var(--color-on-accent)" />
    </svg>
  );
}

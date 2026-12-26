import { getLang, tx } from "./i18n";

const two = (value: number) => String(value).padStart(2, "0");

export function date(value: string | null | undefined) {
  if (!value) return "";
  // A plain date has no time zone and must not shift by one day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split("-").reverse().join("/");
  const at = new Date(value);
  return `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()}`;
}

export function dateTime(value: string | null | undefined) {
  if (!value) return "";
  const at = new Date(value);
  return `${two(at.getHours())}:${two(at.getMinutes())} ${date(value)}`;
}

export function dateTimeFull(value: string | null | undefined) {
  if (!value) return "";
  const at = new Date(value);
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ${date(value)}`;
}

/** "09:12" today, "hôm qua"/"Yesterday", otherwise the date. */
export function ago(value: string | null | undefined, now = new Date()) {
  if (!value) return tx("Chưa có", "None");
  const at = new Date(value);
  const day = (time: Date) => Math.floor((time.getTime() - time.getTimezoneOffset() * 60_000) / 86_400_000);
  const days = day(now) - day(at);
  if (days === 0) return `${two(at.getHours())}:${two(at.getMinutes())}`;
  return days === 1 ? tx("Hôm qua", "Yesterday") : date(value);
}

const locale = () => (getLang() === "en" ? "en-US" : "vi-VN");

export const number = (value: number) => value.toLocaleString(locale());

/** Formats raw numeric input with dot thousand separators: "18000000" -> "18.000.000". */
export function formatDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function formatMoney(value: number, currency?: string | null): string {
  const formatted = Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const code = (currency || "VND").toUpperCase();
  return code === "VND" ? `${formatted} VNĐ` : `${formatted} ${code}`;
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toLocaleString(locale(), { maximumFractionDigits: 1 })} ${units[unit]}`;
}

/** Lower case without Vietnamese marks, so "tran thu ha" finds "Trần Thu Hà". */
export const fold = (text: string) =>
  text
    .toLowerCase()
    .replaceAll("đ", "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** "Laptop X1", without repeating a type that the model already starts with. */
export const deviceName = (type: string, model: string) =>
  fold(model).startsWith(fold(type)) ? model : `${type} ${model}`.trim();

/** Whether every word typed appears somewhere in the values. */
export function matches(query: string, ...values: (string | null | undefined)[]) {
  const text = fold(values.filter(Boolean).join(" "));
  return fold(query)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

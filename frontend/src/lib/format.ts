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

/** "09:12" today, "hôm qua", otherwise the date. */
export function ago(value: string | null | undefined, now = new Date()) {
  if (!value) return "Chưa có";
  const at = new Date(value);
  const day = (time: Date) => Math.floor((time.getTime() - time.getTimezoneOffset() * 60_000) / 86_400_000);
  const days = day(now) - day(at);
  if (days === 0) return `${two(at.getHours())}:${two(at.getMinutes())}`;
  return days === 1 ? "Hôm qua" : date(value);
}

export const number = (value: number) => value.toLocaleString("vi-VN");

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} ${units[unit]}`;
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

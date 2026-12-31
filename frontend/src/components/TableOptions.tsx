import { useEffect, useState, type CSSProperties } from "react";
import { useT } from "../lib/i18n";
import { read, save, usePreference } from "../lib/store";
import type { Snapshot } from "../lib/tableQuery";
import { useMe } from "../me";
import { Icon } from "./Icon";
import { Button, Dialog, IconButton } from "./ui";
import "./tableOptions.css";

type View = { name: string; filters: Snapshot };
type Preferences = { hidden: string[]; compact: boolean; views: View[]; defaultHiddenApplied?: true };
const defaults: Preferences = { hidden: [], compact: false, views: [] };

function parse(raw: string, snapshot: Snapshot, oldHidden: (() => string[]) | undefined, defaultHidden: readonly string[]): Preferences {
  if (!raw) return { ...defaults, hidden: [...new Set([...(oldHidden?.() ?? []), ...defaultHidden])] };
  try {
    const data = JSON.parse(raw);
    const views: View[] = [];
    if (Array.isArray(data.views)) {
      for (const view of data.views) {
        if (typeof view?.name !== "string" || !view.name.trim() || views.some(v => v.name === view.name)) continue;
        if (!view.filters || typeof view.filters !== "object") continue;
        // A view saved before a filter existed leaves that filter at its default.
        const filters = Object.fromEntries(Object.keys(snapshot).map(key => [key, typeof view.filters[key] === "string" ? view.filters[key] : ""]));
        views.push({ name: view.name, filters });
      }
    }
    const hidden: string[] = Array.isArray(data.hidden) ? data.hidden.filter((key: unknown) => typeof key === "string") : [];
    return {
      compact: data.compact === true,
      hidden: data.defaultHiddenApplied === true ? hidden : [...new Set([...hidden, ...defaultHidden])],
      views,
      ...(data.defaultHiddenApplied === true && { defaultHiddenApplied: true }),
    };
  } catch {
    return { ...defaults, hidden: [...defaultHidden] };
  }
}

// List only optional columns in the current layout. Fixed cells (including the identifier) never disappear.
export function useTableOptions(table: string, columns: Record<string, string>, query: {
  snapshot: Snapshot; update: (filters: Snapshot) => void;
}, oldHidden?: () => string[], defaultHidden: readonly string[] = []) {
  const { user } = useMe();
  const key = "table-v1-" + table + "-" + user.id;
  const [stored, persist] = usePreference(key);
  const [fallback, setFallback] = useState<{ key: string; raw: string }>();
  const blocked = fallback?.key === key;
  const prefs = parse(blocked ? fallback.raw : stored, query.snapshot, oldHidden, defaultHidden);
  const upgraded = stored && !blocked && defaultHidden.length > 0 && !prefs.defaultHiddenApplied
    ? JSON.stringify({ ...prefs, defaultHiddenApplied: true }) : "";
  useEffect(() => {
    if (upgraded && read(key) === stored) save(key, upgraded);
  }, [key, stored, upgraded]);
  const change = (patch: (now: Preferences) => Partial<Preferences>) => {
    // Read again: another tab may have saved a filter since this one rendered.
    const now = parse(blocked ? fallback.raw : read(key), query.snapshot, oldHidden, defaultHidden);
    // For a fresh table, the first choice also marks its defaults as applied.
    const raw = JSON.stringify({ ...now, ...patch(now), ...(defaultHidden.length > 0 && { defaultHiddenApplied: true }) });
    persist(raw);
    setFallback(read(key) === raw ? undefined : { key, raw });
  };
  const show = (id: string) => Object.hasOwn(columns, id) && !prefs.hidden.includes(id);
  const count = Object.keys(columns).filter(show).length;
  return {
    show, count,
    style: { "--shown-columns": count } as CSSProperties,
    className: (prefs.compact ? " dense-rows" : "") + (count < Object.keys(columns).length ? " fewer-columns" : ""),
    menu: <Options key={key} {...{ columns, prefs, change, query, defaultHidden }} blocked={blocked} />,
  };
}

function Options({ columns, prefs, change, query, blocked, defaultHidden }: {
  columns: Record<string, string>; prefs: Preferences; change: (patch: (now: Preferences) => Partial<Preferences>) => void;
  query: { snapshot: Snapshot; update: (filters: Snapshot) => void }; blocked: boolean;
  defaultHidden: readonly string[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState("");
  const [name, setName] = useState("");
  const { hidden, compact, views } = prefs;
  const title = t("Tùy chọn bảng", "Table options");
  const duplicate = views.some(v => v.name !== editing && v.name.toLowerCase() === name.trim().toLowerCase());
  const edit = (value = "") => { setName(value); setEditing(value); };
  const close = () => { setOpen(false); edit(); };
  return <>
    <IconButton label={title} aria-haspopup="dialog" onClick={() => setOpen(true)}><Icon name="sliders" size={15} /></IconButton>
    {open && <Dialog title={title} dirty={false} onClose={close}>
      <div className="flex flex-col gap-3">
        <p className="text-muted" role="status">{blocked
          ? t("Bộ nhớ bị chặn, thay đổi chỉ có hiệu lực tạm thời.", "Storage unavailable. Changes are temporary.")
          : t("Tùy chọn và bộ lọc được lưu trong trình duyệt này.", "Options and filters are saved in this browser.")}</p>
        <div className="cluster">
          <b className="flex-1">{t("Mật độ", "Density")}</b>
          <Button small active={!compact} onClick={() => change(() => ({ compact: false }))}>{t("Thoải mái", "Comfortable")}</Button>
          <Button small active={compact} onClick={() => change(() => ({ compact: true }))}>{t("Gọn", "Compact")}</Button>
        </div>
        <div className="cluster">
          <b className="flex-1">{t("Cột hiển thị", "Visible columns")}</b>
          <Button small onClick={() => change(() => ({ hidden: [...defaultHidden] }))}>{t("Về mặc định", "Reset to default")}</Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(columns).map(([key, label]) => <label key={key} className="flex items-center gap-2">
            <input type="checkbox" className="checkbox" checked={!hidden.includes(key)}
              onChange={() => change(now => ({ hidden: hidden.includes(key) ? now.hidden.filter(k => k !== key) : [...now.hidden, key] }))} />
            {label}
          </label>)}
        </div>
        <b>{t("Bộ lọc đã lưu", "Saved filters")}</b>
        <form className="flex gap-2" onSubmit={e => {
          e.preventDefault();
          if (!name.trim() || duplicate) return;
          change(now => ({ views: editing ? now.views.map(v => v.name === editing ? { ...v, name: name.trim() } : v)
            : [...now.views, { name: name.trim(), filters: query.snapshot }] }));
          edit();
        }}>
          <input className="input min-w-0 flex-1" aria-label={t("Tên bộ lọc", "Filter name")} placeholder={t("Tên bộ lọc", "Filter name")}
            value={name} onChange={e => setName(e.target.value)} maxLength={80} />
          <Button type="submit" disabled={!name.trim() || duplicate}>{editing ? t("Lưu tên", "Save name") : t("Lưu bộ lọc", "Save filters")}</Button>
          {editing && <Button onClick={() => edit()}>{t("Hủy", "Cancel")}</Button>}
        </form>
        {duplicate && <p role="alert">{t("Tên bộ lọc đã tồn tại.", "A filter with this name already exists.")}</p>}
        {views.map(v => <div key={v.name} className="flex items-center gap-2">
          <button type="button" className="link min-w-0 flex-1 truncate text-left" title={v.name}
            onClick={() => { query.update(v.filters); close(); }}>{v.name}</button>
          <Button small aria-label={t("Đổi tên ", "Rename ") + v.name} onClick={() => edit(v.name)}>{t("Đổi tên", "Rename")}</Button>
          <Button small aria-label={t("Xóa ", "Delete ") + v.name} onClick={() => {
            change(now => ({ views: now.views.filter(item => item.name !== v.name) }));
            if (editing === v.name) edit();
          }}>{t("Xóa", "Delete")}</Button>
        </div>)}
      </div>
    </Dialog>}
  </>;
}

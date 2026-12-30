import { useQuery } from "@tanstack/react-query";
import { type ReactNode, Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api/client";
import type { SearchHit } from "../api/types";
import { fold } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { type Tone, assetStatuses, serverStatuses, vulnSeverities, vulnStatuses } from "../lib/labels";
import { switchTheme } from "../lib/store";
import { useMe } from "../me";
import { Icon, type IconName } from "./Icon";
import "./commandPalette.css";
import { Status } from "./ui";

export type PalettePage = { path: string; name: string; icon: IconName };
type Dialog = "domain" | "firewall" | "vulnerability";
type Tag = [label: string, tone?: Tone];
type Item = { key: string; group: string; name: string; icon: IconName; detail?: string; tags?: Tag[]; also?: string; run: () => void };

const DomainDialog = lazy(() => import("../pages/Domains").then((page) => ({ default: page.DomainDialog })));
const FirewallDialog = lazy(() => import("../pages/Firewall").then((page) => ({ default: page.FirewallDialog })));
const VulnerabilityDialog = lazy(() => import("./VulnerabilityFormDialog").then((file) => ({ default: file.VulnerabilityFormDialog })));

type Props = { open: boolean; pages: PalettePage[]; dark: boolean; onClose: () => void };

/** Ctrl/⌘+K: finds records and runs quick commands. A new record's form opens over the current page. */
export function CommandPalette({ open, onClose, ...rest }: Props) {
  const [creating, setCreating] = useState<Dialog | null>(null);
  const done = () => setCreating(null);
  return (
    <>
      {open && <Palette {...rest} onClose={onClose} onCreate={setCreating} />}
      <Suspense>
        {creating === "domain" && <DomainDialog record={null} onClose={done} />}
        {creating === "firewall" && <FirewallDialog record={null} onClose={done} />}
        {creating === "vulnerability" && <VulnerabilityDialog open onClose={done} />}
      </Suspense>
    </>
  );
}

function useCommands({ pages, dark, onCreate }: Pick<Props, "pages" | "dark"> & { onCreate: (dialog: Dialog) => void }): Item[] {
  const { lang, setLang, t } = useI18n();
  const { can, canEditServers, canManageVulnerabilities } = useMe();
  const navigate = useNavigate();
  const go = (path: string) => () => void navigate(path);
  const create = t("Tạo mới", "Create");
  const settings = t("Giao diện", "Display");
  // The same rules as the "add" button of each page.
  const forms: [allowed: boolean, key: string, name: string, also: string, icon: IconName, run: () => void][] = [
    [canEditServers(), "server", t("Thêm server", "Add server"), "tao moi new create", "server", go("/servers/new")],
    [can("projects.edit"), "project", t("Tạo dự án", "Create project"), "them moi new add", "folder", go("/projects?new")],
    [can("projects.edit") || canEditServers(), "domain", t("Thêm tên miền, SSL hoặc bản quyền", "Add domain, SSL or license"), "tao moi new create", "globe", () => onCreate("domain")],
    [can("networks.edit") || canEditServers(), "firewall", t("Thêm luật firewall", "Add firewall rule"), "tao moi new create", "firewall", () => onCreate("firewall")],
    [canManageVulnerabilities(), "vulnerability", t("Thêm lỗ hổng", "Add vulnerability"), "tao moi new create", "shield", () => onCreate("vulnerability")],
  ];
  return [
    ...forms.filter(([allowed]) => allowed).map(([, key, name, also, icon, run]) => ({ key: `new-${key}`, group: create, name, also, icon, run })),
    ...pages.map((page) => ({ key: page.path, group: t("Đi tới", "Go to"), name: page.name, icon: page.icon, also: page.path.replaceAll(/[/-]/g, " "), run: go(page.path) })),
    {
      key: "theme", group: settings, icon: dark ? "sun" : "moon", also: "theme giao dien",
      name: dark ? t("Chuyển sang chế độ sáng", "Switch to light mode") : t("Chuyển sang chế độ tối", "Switch to dark mode"),
      run: () => switchTheme(dark ? "light" : "dark"),
    },
    {
      key: "language", group: settings, icon: "globe", also: "language ngon ngu tieng viet anh vietnamese english",
      name: t("Chuyển sang tiếng Anh (English)", "Switch to Vietnamese (Tiếng Việt)"),
      run: () => setLang(lang === "vi" ? "en" : "vi"),
    },
  ];
}

/** Puts hits into words and gives each the address that opens it. */
function useRecords() {
  const { lang, t } = useI18n();
  const { canManageProject, canEditServers } = useMe();
  const navigate = useNavigate();
  const firewallStatus: Record<string, Tag> = {
    draft: [t("Nháp", "Draft"), "off"],
    pending: [t("Chờ duyệt", "Pending"), "warn"],
    active: [t("Đã mở", "Active"), "ok"],
    closed: [t("Đã đóng", "Closed"), "off"],
  };
  const kinds: Record<string, { group: string; icon: IconName; tags?: Record<string, Tag> }> = {
    server: { group: "Server", icon: "server", tags: serverStatuses(lang) },
    project: { group: t("Dự án", "Projects"), icon: "folder" },
    domain: {
      group: t("Tên miền, SSL & bản quyền", "Domains, SSL & licenses"), icon: "globe",
      tags: { domain: [t("Tên miền", "Domain")], ssl: ["SSL"], license: [t("Bản quyền", "License")] },
    },
    vulnerability: { group: t("Lỗ hổng", "Vulnerabilities"), icon: "shield", tags: { ...vulnSeverities(lang), ...vulnStatuses(lang) } },
    vpc: { group: "VPC", icon: "cloud" },
    security_group: { group: "Security Group", icon: "lock" },
    firewall: { group: "Firewall & NAT", icon: "firewall", tags: firewallStatus },
    asset: { group: t("Thiết bị", "Devices"), icon: "screen", tags: assetStatuses(lang) },
    doc: { group: t("Tài liệu vận hành", "Ops docs"), icon: "docs" },
  };

  const addressOf = (hit: SearchHit) => {
    const { id, project_id: project } = hit;
    const inProject = (params: Record<string, string>) => `/projects/${project}?${new URLSearchParams(params)}`;
    // Only people who may edit get a form for one rule; the others see the list it is in.
    const edit = canManageProject(project) || canEditServers(project) ? { edit: id } : undefined;
    switch (hit.entity) {
      case "server": return `/servers/${id}`;
      case "project": return `/projects/${id}`;
      case "asset": return `/assets/${id}`;
      case "vulnerability": return `/vulnerabilities/${id}`;
      case "domain": return `/domains?open=${id}`;
      case "doc": return inProject({ tab: "docs", doc: id });
      case "vpc": return inProject({ tab: "network", section: "vpcs" });
      case "security_group": return inProject({ tab: "network", section: "sgs", ...edit });
      case "firewall":
        if (project && edit) return inProject({ tab: "network", section: "firewall", ...edit });
        // No form to open, so narrow the firewall table to this record.
        return `/firewall?${new URLSearchParams({ "fw.q": hit.name.replaceAll(/ [→·] /g, " "), ...(project && { "fw.project": project }) })}`;
      default: return "/";
    }
  };

  return (hit: SearchHit): Item => {
    const kind = kinds[hit.entity];
    const shared = !hit.project_id && (hit.entity === "domain" || hit.entity === "firewall");
    return {
      key: `${hit.entity}-${hit.id}`,
      group: kind?.group ?? hit.entity,
      name: hit.name,
      icon: kind?.icon ?? "search",
      detail: [shared && t("Dùng chung", "Shared"), hit.detail].filter(Boolean).join(" · "),
      tags: hit.tags.map((tag) => kind?.tags?.[tag] ?? [tag]),
      run: () => void navigate(addressOf(hit)),
    };
  };
}

function useLater(value: string, delay: number) {
  const [later, setLater] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setLater(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return later;
}

const wordsOf = (text: string) => fold(text).split(/\s+/).filter(Boolean);

/** Marks what matched, also when the text has accents the query lacks. */
export function Highlight({ text, words }: { text: string; words: string[] }): ReactNode {
  if (!words.length) return text;
  // `from[i]` is where character i of the folded text starts in the original.
  let folded = "";
  const from: number[] = [];
  let index = 0;
  for (const char of text) {
    const plain = fold(char);
    for (let i = 0; i < plain.length; i++) from.push(index);
    folded += plain;
    index += char.length;
  }
  from.push(text.length);
  if (!folded) return text;
  const marked = Array.from({ length: folded.length }, () => false);
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) marked.fill(true, at, at + word.length);
  }
  const parts: ReactNode[] = [];
  for (let i = 0; i < folded.length;) {
    let end = i + 1;
    while (end < folded.length && marked[end] === marked[i]) end++;
    const part = text.slice(parts.length ? from[i] : 0, from[end]);
    parts.push(marked[i] ? <mark key={i} className="rounded-[2px] bg-accent-soft text-accent">{part}</mark> : part);
    i = end;
  }
  return parts;
}

function Palette({ pages, dark, onClose, onCreate }: Omit<Props, "open"> & { onCreate: (dialog: Dialog) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const commands = useCommands({ pages, dark, onCreate });
  const toItem = useRecords();
  const typed = text.trim();
  const query = useLater(typed, 150);
  const search = useQuery({
    queryKey: ["search", query],
    queryFn: () => api<SearchHit[]>("GET", `/search?q=${encodeURIComponent(query)}`),
    enabled: !!query,
    // Keeps the last results on screen while the next ones load.
    placeholderData: (previous) => (query ? previous : undefined),
  });
  const words = useMemo(() => wordsOf(typed), [typed]);
  const loading = !!typed && (typed !== query || search.isPending || search.isPlaceholderData);
  // Commands match whole words from their start, so they rarely mix with a search for a record.
  const matching = commands.filter((command) => {
    const own = wordsOf(`${command.name} ${command.also ?? ""}`);
    return words.every((word) => own.some((part) => part.startsWith(word)));
  });
  const records = typed ? (search.data ?? []).map(toItem) : [];
  const items = [...matching, ...records];
  const at = Math.max(0, items.findIndex((item) => item.key === active));
  const current = items[at];
  const groups = [...new Set(items.map((item) => item.group))].map((name) => ({ name, items: items.filter((item) => item.group === name) }));

  useLayoutEffect(() => {
    const el = dialog.current;
    const before = document.activeElement;
    el?.showModal();
    input.current?.focus();
    return () => {
      if (el?.open) el.close?.();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const run = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  // Enter pressed before the results arrived opens the first one, never one from the previous search.
  useEffect(() => {
    if (!waiting || loading) return;
    setWaiting(false);
    run(current);
  });

  const move = (index: number) => {
    const next = items[(index + items.length) % items.length];
    if (next) setActive(next.key);
  };

  const shown = current?.key;
  useEffect(() => {
    if (!list.current) return;
    if (at === 0) list.current.scrollTop = 0;
    else list.current.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [at, shown]);

  const status = !typed ? ""
    : loading ? t("Đang tìm…", "Searching…")
    : search.isError ? t("Không tìm được", "Search failed")
    : items.length ? t(`${items.length} kết quả`, items.length === 1 ? "1 result" : `${items.length} results`)
    : t("Không có kết quả", "No results");
  const label = t("Tìm bản ghi hoặc gõ lệnh", "Search records or type a command");

  return (
    <dialog
      ref={dialog}
      aria-label={t("Tìm kiếm và lệnh nhanh", "Search and commands")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
      className="sheet sheet--cmd cmdk"
    >
      <div className="cmd-shell">
        <div className="cmd-head">
          <Icon name="search" size={17} className="cmd-head__icon" />
          <input
            ref={input}
            className="cmd-input"
            type="text"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls="cmdk-list"
            aria-autocomplete="list"
            aria-activedescendant={current && `cmdk-${at}`}
            aria-label={label}
            placeholder={t("Tên, IP, CIDR, mã dự án, tên miền…", "Name, IP, CIDR, project code, domain…")}
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActive(null);
              setWaiting(false);
            }}
            onKeyDown={(event) => {
              // While a Vietnamese input method is composing, these keys belong to it.
              if (event.nativeEvent.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (loading && !active && !matching.length) setWaiting(true);
                else run(current);
                return;
              }
              const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
              if (to === undefined || !items.length) return;
              event.preventDefault();
              move(to);
            }}
          />
          {text && (
            <button
              type="button"
              className="cmd-clear"
              aria-label={t("Xóa từ khóa", "Clear query")}
              onClick={() => {
                setText("");
                setActive(null);
                setWaiting(false);
                input.current?.focus();
              }}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          <button type="button" className="cmd-esc" aria-label={t("Đóng", "Close")} onClick={onClose}>
            ESC
          </button>
        </div>

        <div className="cmd-body scroll-hover" ref={list}>
          <div id="cmdk-list" role="listbox" aria-label={t("Lệnh và kết quả", "Commands and results")} aria-busy={loading}>
            {groups.map((group, index) => (
              <div key={group.name} role="group" aria-labelledby={`cmdk-group-${index}`}>
                <div id={`cmdk-group-${index}`} className="cmd-group">{group.name}</div>
                {group.items.map((item) => {
                  const position = items.indexOf(item);
                  return (
                    <div
                      key={item.key}
                      id={`cmdk-${position}`}
                      role="option"
                      aria-selected={position === at}
                      className={`cmd-item ${position === at ? "is-active" : ""}`}
                      // Not mouseenter: scrolling with the keyboard would hand the choice to a resting pointer.
                      onMouseMove={() => position !== at && setActive(item.key)}
                      onClick={() => run(item)}
                    >
                      <span className="cmd-item__icon">
                        <Icon name={item.icon} size={15} />
                      </span>
                      <span className="cmdk-text">
                        <span className="cmdk-name" title={item.name}><Highlight text={item.name} words={words} /></span>
                        {item.detail && <span className="cmdk-detail" title={item.detail}><Highlight text={item.detail} words={words} /></span>}
                      </span>
                      {!!item.tags?.length && (
                        <span className="cmdk-tags">
                          {item.tags.map(([name, tone]) => tone ? <Status key={name} tone={tone}>{name}</Status> : <span key={name} className="tag">{name}</span>)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {typed && !loading && search.isError && (
            <div className="cmd-empty">
              <p className="font-medium text-text">{t("Chưa tìm được bản ghi", "Could not search records")}</p>
              <p>{search.error.message}</p>
              <button type="button" className="link" onClick={() => void search.refetch()}>{t("Thử lại", "Retry")}</button>
            </div>
          )}
          {typed && !items.length && !search.isError && (
            <div className="cmd-empty">
              {loading ? <p>{t("Đang tìm…", "Searching…")}</p> : (
                <>
                  <p className="font-medium text-text">{t(`Không tìm thấy "${typed}"`, `No results for "${typed}"`)}</p>
                  <p>{t("Thử ít từ hơn, hoặc kiểm tra lại IP và mã.", "Try fewer words, or check the IP or code.")}</p>
                </>
              )}
            </div>
          )}
        </div>
        <div role="status" className="sr-only">{status}</div>

        <div className="cmd-foot" aria-hidden="true">
          <span><kbd className="cmd-kbd">↑</kbd> <kbd className="cmd-kbd">↓</kbd> {t("Chọn", "Navigate")}</span>
          <span><kbd className="cmd-kbd">↵</kbd> {t("Mở", "Open")}</span>
          <span className="ml-auto"><kbd className="cmd-kbd">ESC</kbd> {t("Đóng", "Close")}</span>
        </div>
      </div>
    </dialog>
  );
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects, useServers } from "../api/queries";
import type { SearchHit } from "../api/types";
import { useI18n, useT } from "../lib/i18n";
import { issueLabels } from "../lib/labels";
import { applyTheme, switchTheme, usePreference, useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { Icon, type IconName, Logo } from "./Icon";
import { Toaster } from "./toast";
import { IconButton, Popover, TopbarBreadcrumb, useTopbarCrumbs } from "./ui";

type Item = [path: string, name: string, short: string, icon: IconName];
type MenuGroup = { label: string; items: Item[] };

function useMenuGroups(): MenuGroup[] {
  const t = useT();
  const { can, isAdmin, isSuperAdmin, canViewIpam } = useMe();
  const projects = useProjects();
  const seesProjects = can("projects.view") || !!projects.data?.length;
  const lists = can("projects.edit") || can("servers.edit") || can("assets.edit");
  const projectItems: Item[] = seesProjects
    ? [
        ["/overview", t("Tổng quan", "Overview"), t("Tổng quan", "Overview"), "home"],
        ["/projects", t("Dự án", "Projects"), t("Dự án", "Projects"), "folder"],
        ["/domains", t("Tên miền & SSL", "Domains & SSL"), t("Domain", "Domains"), "key"],
      ]
    : [];
  const groups: MenuGroup[] = [
    {
      label: t("Quản lý dự án", "Project management"),
      items: [
        ...projectItems,
        // An assignee can have tasks without project membership.
        ["/vulnerabilities", t("Lỗ hổng ATTT", "Vulnerabilities"), t("Lỗ hổng", "Vulns"), "shield"],
      ],
    },
    {
      label: t("Quản lý văn phòng", "Office management"),
      items: [
        ...(canViewIpam() ? ([["/ip", t("IP văn phòng", "Office IP"), "IP", "globe"]] as Item[]) : []),
        can("assets.view")
          ? ["/assets", t("PC & thiết bị", "PCs & devices"), t("Thiết bị", "Devices"), "screen"]
          : ["/my-assets", t("Thiết bị của tôi", "My devices"), t("Thiết bị", "Devices"), "screen"],
      ],
    },
    {
      label: t("Quản trị", "Administration"),
      items: [
        ...(seesProjects || can("assets.view") ? ([["/reports", t("Báo cáo", "Reports"), t("Báo cáo", "Reports"), "report"]] as Item[]) : []),
        ...(lists ? ([["/lists", t("Danh mục", "Catalogs"), t("Danh mục", "Catalogs"), "list"]] as Item[]) : []),
        ...(isAdmin ? ([["/users", t("Người dùng", "Users"), t("Người dùng", "Users"), "user"]] as Item[]) : []),
        ...(isSuperAdmin ? ([["/system", t("Hệ thống", "System"), t("Hệ thống", "System"), "gear"]] as Item[]) : []),
      ],
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** Home uses the first entry. Keep the existing landing page while project membership loads. */
export function useMenu(): Item[] {
  const items = useMenuGroups().flatMap((group) => group.items);
  const first = items[0];
  return first?.[0] === "/vulnerabilities" ? [...items.slice(1), first] : items;
}

const SIDE = { min: 192, max: 340, usual: 240 };

/** The menu. Its right edge can be dragged; far enough to the left folds it into icons. */
function Sidebar({ open, onOpen }: { open: boolean; onOpen: (open: boolean) => void }) {
  const t = useT();
  const { pathname } = useLocation();
  const groups = useMenuGroups();
  const [scope] = useProjectScope();
  const servers = useServers();
  const issues = useIssues();
  const nav = useRef<HTMLElement>(null);
  const [saved, setSaved] = usePreference("side-width");
  const [dragging, setDragging] = useState(false);
  const width = Number(saved) || SIDE.usual;
  const resize = (to: number) => {
    const opens = to >= SIDE.min * 0.75;
    if (opens !== open) onOpen(opens);
    if (opens) setSaved(String(Math.round(Math.min(Math.max(to, SIDE.min), SIDE.max))));
  };

  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const inScopeIds = new Set(inScope.map((server) => server.id));
  const flaggedServers = new Set(issues.data?.filter((issue) => issue.entity === "server" && inScopeIds.has(issue.id)).map((issue) => issue.id));
  const vulnerabilityIssues = (issues.data ?? []).filter((issue) => issue.entity === "vulnerability" && (!scope || issue.project_id === scope));
  const issueCount = flaggedServers.size + vulnerabilityIssues.length;
  const countOf = (path: string) => {
    if (path === "/overview" && issueCount) return issueCount;
    return null;
  };
  const isLinkActive = (path: string, isActive: boolean) => {
    if (isActive) return true;
    if (path === "/projects") {
      return pathname.startsWith("/servers") || pathname.startsWith("/firewall") || pathname === "/import/servers";
    }
    if (path === "/assets") {
      return pathname === "/import/assets";
    }
    return false;
  };

  return (
    <nav
      ref={nav}
      className={`sidebar ${open ? "is-open" : ""} ${dragging ? "is-dragging" : ""}`}
      style={{ "--side": `${width}px` } as CSSProperties}
      aria-label={t("Điều hướng chính", "Main navigation")}
    >
      <div className="sidebar-head">
        <Link className="brand sidebar-brand" to="/" title="InfraPlot">
          <span className="sidebar-brand__eyebrow">
            <Logo size={open ? 18 : 24} />
            <span className="sidebar-brand__tag">INFRASTRUCTURE</span>
          </span>
          <span className="sidebar-brand__wordmark">
            <strong>INFRA</strong>
            <span>PLOT</span>
          </span>
        </Link>
        <IconButton
          className="sidebar-toggle"
          label={open ? t("Thu gọn menu", "Collapse sidebar") : t("Mở rộng menu", "Expand sidebar")}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ transform: open ? undefined : "scaleX(-1)" }}
          >
            <path d="M2.5 3v10" />
            <path d="M13.5 8H5.5" />
            <path d="M8.5 5 5.5 8l3 3" />
          </svg>
        </IconButton>
      </div>
      <div className="sidebar-nav">
        {groups.map((group, index) => (
          <div key={group.label} className={`sidebar-group ${index > 0 ? "sidebar-group--next" : ""}`}>
            <span className="sidebar-group__label">{group.label}</span>
            {group.items.map(([path, name, short, icon]) => {
              const count = countOf(path);
              return (
                <NavLink
                  key={path}
                  to={path}
                  title={name}
                  className={({ isActive }) => `nav-link ${isLinkActive(path, isActive) ? "is-active" : ""}`}
                >
                  <Icon name={icon} size={16} />
                  <span className="nav-link__full">{name}</span>
                  <span className="nav-link__short">{short}</span>
                  {count !== null && <span className="nav-link__count">{count}</span>}
                </NavLink>
              );
            })}
          </div>
        ))}
      </div>
      <div className="sidebar-footer">
        <UserMenu />
      </div>
      <div
        className="sidebar-edge"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t("Độ rộng menu", "Sidebar width")}
        aria-valuemin={0}
        aria-valuemax={SIDE.max}
        aria-valuenow={open ? width : 0}
        title={t("Kéo để đổi độ rộng, bấm đúp để về mặc định", "Drag to resize, double-click to reset")}
        onPointerDown={(event) => {
          if (event.button) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => dragging && nav.current && resize(event.clientX - nav.current.getBoundingClientRect().left)}
        onLostPointerCapture={() => setDragging(false)}
        onDoubleClick={() => resize(SIDE.usual)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") resize(open && width > SIDE.min ? width - 20 : 0);
          else if (event.key === "ArrowRight") resize(open ? width + 20 : width);
          else return;
          event.preventDefault();
        }}
      />
    </nav>
  );
}

export function Shell() {
  const t = useT();
  const location = useLocation();
  const groups = useMenuGroups();
  const [side, setSide] = usePreference("side");
  const [theme] = usePreference("theme");
  const [open, setOpen] = useState<"search" | null>(null);
  const crumbs = useTopbarCrumbs();
  const wide = side !== "0";
  const dark = theme === "dark" || (!theme && document.documentElement.classList.contains("theme-dark"));

  const fallbackCrumbs = (() => {
    if (crumbs.length > 0) return crumbs;
    if (location.pathname.startsWith("/profile")) {
      return [{ label: t("Tài khoản", "Account") }, { label: t("Hồ sơ cá nhân", "Profile") }];
    }
    if (location.pathname === "/servers") {
      return [{ label: t("Quản lý dự án", "Project management") }, { label: t("Server", "Servers") }];
    }
    for (const group of groups) {
      const hit = group.items.find(([path]) => location.pathname === path || location.pathname.startsWith(`${path}/`));
      if (hit) {
        return group.label === hit[1] ? [{ label: hit[1] }] : [{ label: group.label }, { label: hit[1] }];
      }
    }
    return [];
  })();

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!document.querySelector("dialog[open]")) setOpen("search");
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  return (
    <div className="app app--shell">
      <a href="#main" className="btn btn--primary sr-only focus:not-sr-only focus:absolute focus:z-30">
        {t("Tới nội dung chính", "Skip to main content")}
      </a>
      <Sidebar open={wide} onOpen={(open) => setSide(open ? "1" : "0")} />
      <div className="shell-main">
        <header className="topbar">
          <div className="topbar-left">
            {fallbackCrumbs.length > 0 && <TopbarBreadcrumb items={fallbackCrumbs} />}
          </div>
          <button
            type="button"
            className="btn topbar-search"
            aria-haspopup="dialog"
            aria-label={t("Tìm kiếm", "Search")}
            onClick={() => setOpen("search")}
          >
            <Icon name="search" size={14} />
            <span className="min-w-0 flex-1 truncate text-left">
              {t("Tìm tên, IP, VMID, dự án, owner", "Search name, IP, VMID, project, owner")}
            </span>
            <span className="mono shortcut">⌘K</span>
          </button>
          <div className="topbar-right">
            <AlertsBell />
            <IconButton
              label={dark ? t("Chuyển sang chế độ sáng", "Switch to light mode") : t("Chuyển sang chế độ tối", "Switch to dark mode")}
              onClick={(event) => switchTheme(dark ? "light" : "dark", { x: event.clientX, y: event.clientY })}
            >
              <Icon name={dark ? "sun" : "moon"} size={16} />
            </IconButton>
          </div>
        </header>
        <div className="layout scroll-hover flex min-w-0 flex-1 gap-3 p-4">
          <main id="main" key={location.pathname.replace(/^\/assets\/[0-9a-f-]{36}$/, "/assets")} className="layout-split flex min-w-0 flex-1 gap-3">
            <Outlet />
          </main>
        </div>
      </div>
      {open === "search" && <SearchDialog onClose={() => setOpen(null)} />}
      <Toaster />
    </div>
  );
}

function AlertsBell() {
  const { lang, t } = useI18n();
  const { user } = useMe();
  const labels = issueLabels(lang);
  const issues = useIssues();
  const [open, setOpen] = useState(false);
  const items = issues.data ?? [];
  const storageKey = `infraplot:alerts-read:${user.id}`;

  const [readKeys, setReadKeys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  });

  const persistRead = (next: string[]) => {
    setReadKeys(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Ignore quota/private-mode storage errors.
    }
  };

  const alertKey = (item: (typeof items)[number]) => `${item.entity}:${item.id}:${item.issue}:${item.detail ?? ""}`;
  const readSet = new Set(readKeys);
  const unreadCount = items.reduce((sum, item) => sum + (readSet.has(alertKey(item)) ? 0 : 1), 0);

  const markRead = (key: string) => {
    if (readSet.has(key)) return;
    const active = new Set(items.map(alertKey));
    const pruned = readKeys.filter((k) => active.has(k));
    persistRead([...pruned, key]);
  };

  const markAllRead = () => {
    persistRead(items.map(alertKey));
  };

  const linkOf = (entity: string, id: string) => {
    if (entity === "server") return `/servers/${id}`;
    if (entity === "asset") return `/assets/${id}`;
    if (entity === "domain") return "/domains";
    if (entity === "vulnerability") return `/vulnerabilities/${id}`;
    return "/overview";
  };

  return (
    <div className="relative">
      <IconButton
        className="relative"
        label={t("Thông báo & cảnh báo", "Alerts & notifications")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" size={16} />
        {unreadCount > 0 && (
          <span className="pointer-events-none absolute -top-0.5 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-accent px-1 text-[9.5px] font-bold leading-none text-white ring-2 ring-surface tabular-nums">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </IconButton>
      <Popover label={t("Cảnh báo hệ thống", "System alerts")} open={open} onClose={() => setOpen(false)} className="top-[calc(100%+8px)] right-0 w-[356px] max-w-[calc(100vw-24px)]">
        <div className="popover-head flex items-center justify-between gap-2">
          <span>
            {unreadCount > 0
              ? t(`Cảnh báo (${unreadCount} mới / ${items.length})`, `Alerts (${unreadCount} unread / ${items.length})`)
              : t(`Cảnh báo (${items.length})`, `Alerts (${items.length})`)}
          </span>
          <div className="flex items-center gap-2.5">
            {unreadCount > 0 && (
              <button
                type="button"
                className="link !text-[11px] !font-medium normal-case tracking-normal"
                onClick={markAllRead}
              >
                {t("Đọc hết", "Mark all read")}
              </button>
            )}
            <Link className="link !text-[11px] !font-normal normal-case tracking-normal" to="/overview" onClick={() => setOpen(false)}>
              {t("Tổng quan", "Overview")}
            </Link>
          </div>
        </div>
        {items.length > 0 ? (
          <div className="scroll-hover max-h-[360px] overflow-y-auto">
            {items.slice(0, 30).map((item, idx) => {
              const key = alertKey(item);
              const isRead = readSet.has(key);
              return (
                <Link
                  key={`${key}-${idx}`}
                  to={linkOf(item.entity, item.id)}
                  className={`list-item !items-start !py-2 ${isRead ? "opacity-60" : ""}`}
                  onClick={() => {
                    markRead(key);
                    setOpen(false);
                  }}
                >
                  <Icon
                    name={item.issue === "domain_expiring" ? "key" : "warning"}
                    size={14}
                    className={`mt-0.5 flex-none ${item.issue === "domain_expiring" ? "text-error" : "text-warn"}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`truncate text-[12.5px] ${isRead ? "font-normal" : "font-semibold"}`}>{item.name}</span>
                      {!isRead && <span className="h-1.5 w-1.5 flex-none rounded-full bg-accent" aria-hidden="true" />}
                    </div>
                    <div className="truncate text-[11.5px] text-muted">
                      {labels[item.issue] ?? item.issue}
                      {item.detail ? ` · ${item.detail}` : ""}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="px-3 py-5 text-center text-[12.5px] text-muted">
            {t("Không có cảnh báo nào cần xử lý.", "All clear — no active alerts.")}
          </div>
        )}
      </Popover>
    </div>
  );
}

export async function signOut() {
  await api("POST", "/auth/logout").catch(() => undefined);
  // A full reload drops everything the previous person could see from memory.
  window.location.assign("/");
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "?";
  const last = parts.at(-1);
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}

function UserMenu() {
  const { lang, setLang, t } = useI18n();
  const { user } = useMe();
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("theme-dark"));
  return (
    <div className="relative w-full">
      <button
        type="button"
        className="sidebar-user"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t(`Tài khoản ${user.name}`, `Account ${user.name}`)}
        onClick={() => setOpen(!open)}
      >
        <span className="sidebar-avatar" aria-hidden="true">
          {user.avatar_version > 0 ? (
            <img src={`/api/v1/users/${user.id}/avatar?v=${user.avatar_version}`} alt="" className="h-full w-full rounded-full object-cover" />
          ) : (
            initials(user.name)
          )}
        </span>
        <span className="user-name min-w-0 flex-1 truncate text-left">{user.name}</span>
      </button>
      <Popover label={t("Tài khoản", "Account")} open={open} onClose={() => setOpen(false)} className="user-popover bottom-[46px] left-0 w-[244px]">
        <Link className="user-popover__head" to="/profile" onClick={() => setOpen(false)} title={t("Mở hồ sơ cá nhân", "Open profile")}>
          <span className="user-popover__avatar" aria-hidden="true">
            {user.avatar_version > 0 ? (
              <img src={`/api/v1/users/${user.id}/avatar?v=${user.avatar_version}`} alt="" className="h-full w-full rounded-full object-cover" />
            ) : (
              initials(user.name)
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{user.name}</div>
            <div className="truncate text-[12px] text-muted">{user.email}</div>
          </div>
          <Icon name="right" size={14} className="text-muted" />
        </Link>
        <div className="user-popover__items">
          <button
            type="button"
            className="user-popover__item"
            onClick={(event) => {
              switchTheme(dark ? "light" : "dark", { x: event.clientX, y: event.clientY });
              setDark(!dark);
            }}
          >
            <Icon name={dark ? "sun" : "moon"} size={16} />
            <span>{dark ? t("Chế độ sáng", "Light mode") : t("Chế độ tối", "Dark mode")}</span>
          </button>
          <div className="user-popover__item !cursor-default hover:!bg-transparent">
            <Icon name="globe" size={16} />
            <span className="flex-1 text-left">{t("Ngôn ngữ", "Language")}</span>
            <div className="lang-pill" role="group" aria-label={t("Ngôn ngữ", "Language")}>
              <button type="button" className={lang === "vi" ? "is-active" : ""} onClick={() => setLang("vi")}>
                VI
              </button>
              <button type="button" className={lang === "en" ? "is-active" : ""} onClick={() => setLang("en")}>
                EN
              </button>
            </div>
          </div>
          <button type="button" className="user-popover__item" onClick={signOut}>
            <Icon name="logout" size={16} />
            <span>{t("Đăng xuất", "Sign out")}</span>
          </button>
        </div>
      </Popover>
    </div>
  );
}

function getPlaces(t: <T>(vi: T, en: T) => T): Record<string, [string, string, IconName]> {
  return {
    server: ["Server", "/servers/", "server"],
    project: [t("Dự án", "Project"), "/projects/", "folder"],
    asset: [t("Thiết bị", "Device"), "/assets/", "screen"],
    doc: [t("Tài liệu vận hành", "Ops doc"), "", "docs"],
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

/** Marks the part of a result that matched. */
function Highlight({ text, part }: { text: string; part: string }): ReactNode {
  const at = part ? text.toLowerCase().indexOf(part.toLowerCase()) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[2px] bg-accent-soft text-accent">{text.slice(at, at + part.length)}</mark>
      {text.slice(at + part.length)}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const places = getPlaces(t);
  const navigate = useNavigate();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const query = useLater(text.trim(), 150);
  const hits = useQuery({
    queryKey: ["search", query],
    queryFn: () => api<SearchHit[]>("GET", `/search?q=${encodeURIComponent(query)}`),
    enabled: !!query,
    placeholderData: (previous) => (query ? previous : undefined),
  });
  const found = query ? (hits.data ?? []) : [];

  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();
  }, []);

  const go = (hit: SearchHit | undefined) => {
    if (!hit) return;
    client.removeQueries({ queryKey: ["search"] });
    onClose();
    if (hit.entity === "doc" && hit.project_id) {
      void navigate(`/projects/${hit.project_id}?tab=docs&doc=${hit.id}`);
      return;
    }
    void navigate(`${places[hit.entity]?.[1] ?? "/"}${hit.id}`);
  };

  return (
    <dialog
      ref={dialog}
      aria-label={t("Tìm kiếm", "Search")}
      onClose={onClose}
      onMouseDown={(event) => event.target === event.currentTarget && dialog.current?.close()}
      className="sheet sheet--cmd"
    >
      <div className="cmd-shell" onMouseDown={(event) => event.stopPropagation()}>
        <div className="cmd-head">
          <Icon name="search" size={17} className="cmd-head__icon" />
          <input
            ref={input}
            className="cmd-input"
            type="text"
            role="combobox"
            aria-expanded={found.length > 0}
            aria-controls="search-results"
            aria-activedescendant={found[at] ? `hit-${at}` : undefined}
            aria-label={t("Tìm tên, IP, VMID, dự án, owner", "Search name, IP, VMID, project, owner")}
            placeholder={t("Tìm server, IP, VMID, dự án, owner…", "Search servers, IP, VMID, project, owner…")}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setAt(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                go(found[at]);
                return;
              }
              const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
              if (!step || !found.length) return;
              event.preventDefault();
              const next = (at + step + found.length) % found.length;
              setAt(next);
              list.current?.querySelector(`#hit-${next}`)?.scrollIntoView({ block: "nearest" });
            }}
          />
          {text && (
            <button
              type="button"
              className="cmd-clear"
              aria-label={t("Xóa từ khóa", "Clear query")}
              onClick={() => {
                setText("");
                setAt(0);
                input.current?.focus();
              }}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          <button type="button" className="cmd-esc" onClick={() => dialog.current?.close()}>
            ESC
          </button>
        </div>

        <div id="search-results" ref={list} role="listbox" aria-label={t("Kết quả", "Results")} className="cmd-body scroll-hover">
          {found.map((hit, index) => (
            <div key={hit.id}>
              {found[index - 1]?.entity !== hit.entity && (
                <div className="cmd-group">{places[hit.entity]?.[0]}</div>
              )}
              <div
                id={`hit-${index}`}
                role="option"
                aria-selected={index === at}
                className={`cmd-item ${index === at ? "is-active" : ""}`}
                onMouseEnter={() => setAt(index)}
                onClick={() => go(hit)}
              >
                <span className="cmd-item__icon">
                  <Icon name={places[hit.entity]?.[2] ?? "search"} size={15} />
                </span>
                <span className="cmd-item__name">
                  <Highlight text={hit.name} part={query} />
                </span>
                <span className="cmd-item__detail">
                  <Highlight text={hit.detail} part={query} />
                </span>
              </div>
            </div>
          ))}
          {!query && (
            <div className="cmd-empty">
              <p>{t("Gõ tên server, địa chỉ IP, VMID, mã dự án hoặc người phụ trách.", "Type a server name, IP address, VMID, project code, or owner.")}</p>
            </div>
          )}
          {query && hits.isFetching && !found.length && (
            <div className="cmd-empty">
              <p>{t("Đang tìm kiếm…", "Searching…")}</p>
            </div>
          )}
          {query && hits.isSuccess && !found.length && (
            <div className="cmd-empty">
              <p className="text-text font-medium">{t(`Không tìm thấy "${query}"`, `No results for "${query}"`)}</p>
              <p>{t("Thử từ khóa ngắn hơn hoặc kiểm tra lại IP / VMID.", "Try fewer characters or check the IP / VMID.")}</p>
            </div>
          )}
        </div>

        <div className="cmd-foot">
          <span>
            <kbd className="cmd-kbd">↑</kbd> <kbd className="cmd-kbd">↓</kbd> {t("Chọn", "Navigate")}
          </span>
          <span>
            <kbd className="cmd-kbd">↵</kbd> {t("Mở", "Open")}
          </span>
          <span className="ml-auto">
            <kbd className="cmd-kbd">ESC</kbd> {t("Đóng", "Close")}
          </span>
        </div>
      </div>
    </dialog>
  );
}

applyTheme();

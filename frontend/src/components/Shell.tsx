import { expiryIcon, healthIcon } from "../lib/monitor";
import { daysUntil } from "../lib/worklist";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects } from "../api/queries";
import { useI18n, useT } from "../lib/i18n";
import { issueLabels } from "../lib/labels";
import { applyTheme, switchTheme, usePreference, useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { CommandPalette, type PalettePage } from "./CommandPalette";
import { Icon, type IconName, Logo } from "./Icon";
import { Toaster } from "./toast";
import { endViewAs, ViewAsBanner, ViewAsDialog } from "./ViewAs";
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

/** The page to open after signing in, or null until it is known whether this person has projects. */
export function useHomePath(): string | null {
  const { can } = useMe();
  const projects = useProjects();
  const paths = useMenuGroups().flatMap((group) => group.items.map(([path]) => path));
  if (!can("projects.view") && projects.isPending) return null;
  // Vulnerabilities is always offered, even without projects.
  return paths.find((path) => path !== "/vulnerabilities") ?? "/profile";
}

/** Every page the menu offers, and the ones reached from inside a project. */
function usePages(): PalettePage[] {
  const t = useT();
  const groups = useMenuGroups();
  const pages = groups.flatMap((group) => group.items.map(([path, name, , icon]) => ({ path, name, icon })));
  if (pages.some((page) => page.path === "/projects")) {
    pages.push(
      { path: "/servers", name: t("Server", "Servers"), icon: "server" },
      { path: "/firewall", name: "Firewall & NAT", icon: "firewall" },
    );
  }
  pages.push({ path: "/profile", name: t("Hồ sơ cá nhân", "Profile"), icon: "user" });
  return pages;
}

function useDark() {
  const [theme] = usePreference("theme");
  return theme === "dark" || (!theme && document.documentElement.classList.contains("theme-dark"));
}

const SIDE = { min: 192, max: 340, usual: 240 };

/** The menu. Its right edge can be dragged; far enough to the left folds it into icons. */
function Sidebar({ open, onOpen }: { open: boolean; onOpen: (open: boolean) => void }) {
  const t = useT();
  const { pathname } = useLocation();
  const groups = useMenuGroups();
  const [scope] = useProjectScope();
  const issues = useIssues(false, scope);
  const nav = useRef<HTMLElement>(null);
  const [saved, setSaved] = usePreference("side-width");
  const [dragging, setDragging] = useState(false);
  const width = Number(saved) || SIDE.usual;
  const resize = (to: number) => {
    const opens = to >= SIDE.min * 0.75;
    if (opens !== open) onOpen(opens);
    if (opens) setSaved(String(Math.round(Math.min(Math.max(to, SIDE.min), SIDE.max))));
  };

  // The same number as the to-do list on that page.
  const issueCount = new Set((issues.data ?? []).map((issue) => issue.id)).size;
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
  const pages = usePages();
  const [searching, setSearching] = useState(false);
  const crumbs = useTopbarCrumbs();
  const wide = side !== "0";
  const dark = useDark();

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
        if (!document.querySelector("dialog[open]")) setSearching(true);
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
        <ViewAsBanner />
        <header className="topbar">
          <div className="topbar-left">
            {fallbackCrumbs.length > 0 && <TopbarBreadcrumb items={fallbackCrumbs} />}
          </div>
          <button
            type="button"
            className="btn topbar-search"
            aria-haspopup="dialog"
            aria-label={t("Tìm kiếm và lệnh nhanh", "Search and commands")}
            onClick={() => setSearching(true)}
          >
            <Icon name="search" size={14} />
            <span className="min-w-0 flex-1 truncate text-left">
              {t("Tìm tên, IP, dự án hoặc gõ lệnh", "Search name, IP, project or run a command")}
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
        <div className="layout flex min-w-0 flex-1 gap-3 p-4">
          <main id="main" key={location.pathname.replace(/^\/assets\/[0-9a-f-]{36}$/, "/assets")} className="layout-split flex min-w-0 flex-1 gap-3">
            <Outlet />
          </main>
        </div>
      </div>
      <CommandPalette open={searching} pages={pages} dark={dark} onClose={() => setSearching(false)} />
      <Toaster />
    </div>
  );
}

function AlertsBell() {
  const { lang, t } = useI18n();
  const { user } = useMe();
  const labels = issueLabels(lang);
  const [open, setOpen] = useState(false);
  const [scope] = useProjectScope();
  const issues = useIssues(open, scope);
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

  const alertKey = (item: (typeof items)[number]) => `${item.entity}:${item.id}:${item.issue}:${item.since ?? item.detail}`;
  const readSet = new Set(readKeys);
  const grouped = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${item.entity}:${item.id}`;
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  }
  const alerts = [...grouped.values()];
  const count = alerts.length;
  const isUnread = (group: typeof items) => group.some((item) => !readSet.has(alertKey(item)));
  const unreadCount = alerts.filter(isUnread).length;

  const markRead = (group: typeof items) => {
    const keys = new Set(group.map(alertKey));
    persistRead(items.map(alertKey).filter((key) => readSet.has(key) || keys.has(key)));
  };

  const markAllRead = () => persistRead(items.map(alertKey));

  const linkOf = (entity: string, id: string) => {
    if (entity === "server") return `/servers/${id}`;
    if (entity === "asset") return `/assets/${id}`;
    if (entity === "domain") return `/domains?open=${id}`;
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
          <span className="pointer-events-none absolute -top-0.5 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold leading-none text-on-accent ring-2 ring-surface tabular-nums">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </IconButton>
      <Popover label={t("Cảnh báo hệ thống", "System alerts")} open={open} onClose={() => setOpen(false)} className="top-[calc(100%+8px)] right-0 w-[356px] max-w-[calc(100vw-24px)]">
        <div className="popover-head flex items-center justify-between gap-2">
          <span>
            {unreadCount > 0
              ? t(`Cảnh báo (${unreadCount} mới / ${count})`, `Alerts (${unreadCount} unread / ${count})`)
              : t(`Cảnh báo (${count})`, `Alerts (${count})`)}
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
          <div className="max-h-[360px] overflow-y-auto">
            {alerts.slice(0, 30).map((group) => {
              const item = group[0]!;
              const isRead = !isUnread(group);
              return (
                <Link
                  key={alertKey(item)}
                  to={linkOf(item.entity, item.id)}
                  className={`list-item !items-start !py-2 ${isRead ? "opacity-60" : ""}`}
                  onClick={() => {
                    markRead(group);
                    setOpen(false);
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`truncate text-[12.5px] ${isRead ? "font-normal" : "font-semibold"}`}>{item.name}</span>
                      {!isRead && <span className="h-1.5 w-1.5 flex-none rounded-full bg-accent" aria-hidden="true" />}
                    </div>
                    {group.map((problem) => {
                      const down = problem.issue === "domain_down";
                      const days = daysUntil(problem.detail) ?? 0;
                      const label = problem.issue === "cert_expiring"
                        ? days < 0 ? t("Cert hết hạn", "Cert expired") : t("Cert sắp hết hạn", "Cert expiring")
                        : problem.reason ?? labels[problem.issue] ?? problem.issue;
                      return (
                        <div key={alertKey(problem)} className="flex items-start gap-1.5 text-[11.5px] text-muted">
                          <Icon name={down ? healthIcon("down", problem.stopped) : expiryIcon(days)} size={14}
                            className={`mt-0.5 flex-none ${down || days <= 14 ? "text-error" : "text-warn"}`} />
                          <span>{label}{problem.detail ? ` · ${problem.detail}` : ""}</span>
                        </div>
                      );
                    })}
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="px-3 py-5 text-center text-[12.5px] text-muted">
            {issues.error ? t("Không tải được cảnh báo", "Could not load alerts") : issues.isPending ? t("Đang tải…", "Loading…")
              : t("Không có cảnh báo nào cần xử lý.", "All clear — no active alerts.")}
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
  const { user, viewer, isSuperAdmin } = useMe();
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const dark = useDark();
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
          {viewer ? (
            <button type="button" className="user-popover__item" onClick={() => void endViewAs()}>
              <Icon name="eye" size={16} />
              <span>{t("Trở về tài khoản của tôi", "Back to my account")}</span>
            </button>
          ) : isSuperAdmin && (
            <button type="button" className="user-popover__item" aria-haspopup="dialog" onClick={() => { setOpen(false); setChoosing(true); }}>
              <Icon name="eye" size={16} />
              <span>{t("Xem bằng tài khoản khác", "View as another account")}</span>
            </button>
          )}
          <button type="button" className="user-popover__item" onClick={signOut}>
            <Icon name="logout" size={16} />
            <span>{t("Đăng xuất", "Sign out")}</span>
          </button>
        </div>
      </Popover>
      {choosing && <ViewAsDialog onClose={() => setChoosing(false)} />}
    </div>
  );
}

applyTheme();

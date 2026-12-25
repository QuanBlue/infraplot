import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api } from "../api/client";
import { useProjects } from "../api/queries";
import type { SearchHit } from "../api/types";
import { matches } from "../lib/format";
import { ROLES } from "../lib/labels";
import { applyTheme, switchTheme, usePreference, useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { Icon, type IconName, Logo } from "./Icon";
import { Toaster } from "./toast";
import { Button, Dialog, IconButton, Loaded, Popover, Tabs } from "./ui";

type Item = [path: string, name: string, short: string, icon: IconName];

/** Hides screens someone cannot use. People without projects only see their devices. */
export function useMenu(): Item[] {
  const { can, isAdmin } = useMe();
  const projects = useProjects();
  const seesProjects = can("projects.view") || !!projects.data?.length;
  const lists = can("servers.edit") || can("assets.edit");
  return [
    ...(seesProjects
      ? ([
          ["/overview", "Tổng quan", "Tổng quan", "home"],
          ["/servers", "Server", "Server", "server"],
        ] as Item[])
      : []),
    ...(can("networks.view") ? ([["/ip", "IP", "IP", "globe"]] as Item[]) : []),
    ...(seesProjects ? ([["/projects", "Dự án", "Dự án", "folder"]] as Item[]) : []),
    can("assets.view")
      ? ["/assets", "PC & thiết bị", "Thiết bị", "screen"]
      : ["/my-assets", "Thiết bị của tôi", "Thiết bị", "screen"],
    ...(seesProjects || can("assets.view") ? ([["/reports", "Báo cáo", "Báo cáo", "report"]] as Item[]) : []),
    ...(lists ? ([["/lists", "Danh mục", "Danh mục", "list"]] as Item[]) : []),
    ...(isAdmin
      ? ([
          ["/users", "Người dùng", "Người dùng", "user"],
          ["/system", "Hệ thống", "Hệ thống", "gear"],
        ] as Item[])
      : []),
  ];
}

export function Shell() {
  const menu = useMenu();
  const { can } = useMe();
  const location = useLocation();
  const [side, setSide] = usePreference("side");
  const [scope] = useProjectScope();
  const [open, setOpen] = useState<"projects" | "search" | null>(null);
  const projects = useProjects();
  const project = projects.data?.find((item) => item.id === scope);
  const wide = side === "1";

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
    <div className="app">
      <a href="#main" className="btn btn--primary sr-only focus:not-sr-only focus:absolute focus:z-30">
        Tới nội dung chính
      </a>
      <header className="cluster topbar gap-2.5 py-[9px] pr-3 pl-[18px]">
        <IconButton
          label={wide ? "Thu gọn menu" : "Mở rộng menu"}
          aria-expanded={wide}
          onClick={() => setSide(wide ? "" : "1")}
        >
          <Icon name="menu" size={16} />
        </IconButton>
        <Link className="brand flex items-center gap-2" to="/">
          <Logo />
          InfraPlot
        </Link>
        {!!projects.data?.length && (
          <button
            type="button"
            className={`btn project-switch ${project ? "is-active" : ""}`}
            aria-haspopup="dialog"
            title={`Chọn dự án: ${project?.name ?? "Tất cả dự án"}`}
            onClick={() => setOpen("projects")}
          >
            <Icon name="folder" />
            <span>{project?.name ?? "Tất cả dự án"}</span>
            <Icon name="down" />
          </button>
        )}
        <button
          type="button"
          className="btn min-w-0 flex-[0_1_460px] !text-muted"
          aria-haspopup="dialog"
          aria-label="Tìm kiếm"
          onClick={() => setOpen("search")}
        >
          <Icon name="search" />
          <span className="min-w-0 flex-1 truncate text-left">Tìm tên, IP, VMID, dự án, owner</span>
          <span className="mono shortcut !text-[11.5px]">Ctrl K</span>
        </button>
        <div className="flex-1" />
        {can("servers.edit") && (
          <Link className="btn btn--primary" to="/servers/new">
            <Icon name="plus" />
            Thêm server
          </Link>
        )}
        <UserMenu />
      </header>
      <div className="layout flex min-w-0 flex-1 gap-2 pr-3 pb-3">
        <nav className={`sidebar ${wide ? "is-open" : ""}`} aria-label="Điều hướng chính">
          {menu.map(([path, name, short, icon]) => (
            <NavLink key={path} to={path} title={name} className={({ isActive }) => `nav-link ${isActive ? "is-active" : ""}`}>
              <Icon name={icon} size={18} />
              <span className="nav-link__full">{name}</span>
              <span className="nav-link__short">{short}</span>
            </NavLink>
          ))}
        </nav>
        <main id="main" key={location.pathname.replace(/^\/assets\/[0-9a-f-]{36}$/, "/assets")} className="layout-split enter flex min-w-0 flex-1 gap-2">
          <Outlet />
        </main>
      </div>
      {open === "projects" && <ProjectDialog onClose={() => setOpen(null)} />}
      {open === "search" && <SearchDialog onClose={() => setOpen(null)} />}
      <Toaster />
    </div>
  );
}

export async function signOut() {
  await api("POST", "/auth/logout").catch(() => undefined);
  // A full reload drops everything the previous person could see from memory.
  window.location.assign("/");
}

function UserMenu() {
  const { user } = useMe();
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("theme-dark"));
  return (
    <div className="relative">
      <Button aria-haspopup="menu" aria-expanded={open} aria-label={`Tài khoản ${user.name}`} onClick={() => setOpen(!open)}>
        <Icon name="user" />
        <span className="user-name max-w-40 truncate">{user.name}</span>
        <Icon name="down" />
      </Button>
      <Popover label="Tài khoản" open={open} onClose={() => setOpen(false)} className="top-[38px] right-0 w-[210px]">
        <p className="px-2.5 py-1.5 text-muted">{ROLES[user.role][0]}</p>
        <Link className="list-item" to="/profile" onClick={() => setOpen(false)}>
          Hồ sơ cá nhân
        </Link>
        <button
          type="button"
          className="list-item"
          onClick={(event) => {
            switchTheme(dark ? "light" : "dark", { x: event.clientX, y: event.clientY });
            setDark(!dark);
          }}
        >
          {dark ? "Chế độ sáng" : "Chế độ tối"}
        </button>
        <button type="button" className="list-item" onClick={signOut}>
          Đăng xuất
        </button>
      </Popover>
    </div>
  );
}

function ProjectDialog({ onClose }: { onClose: () => void }) {
  const { can } = useMe();
  const projects = useProjects();
  const [scope, setScope] = useProjectScope();
  const [saved, setRecent] = usePreference("recent");
  const [tab, setTab] = useState<"all" | "recent">("all");
  const [query, setQuery] = useState("");
  const recent = saved.split(" ").filter(Boolean);
  const pick = (id: string) => {
    setScope(id);
    if (id) setRecent([id, ...recent.filter((item) => item !== id)].slice(0, 5).join(" "));
    onClose();
  };
  return (
    <Dialog title="Chọn dự án" wide onClose={onClose}>
      <input
        className="input"
        type="search"
        autoFocus
        aria-label="Tìm dự án"
        placeholder="Tên, mã dự án hoặc owner"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <Tabs label="Nhóm dự án" value={tab} onChange={setTab} items={[["all", "Tất cả"], ["recent", "Gần đây"]]} />
      <Loaded query={projects}>
        {(data) => {
          const found = data.filter(
            (project) =>
              !project.archived &&
              (tab === "all" || recent.includes(project.id)) &&
              matches(query, project.name, project.code, project.owner),
          );
          return (
            <>
              <table className="table">
                <thead>
                  <tr>
                    <th className="w-[44%]">Tên</th>
                    <th>Mã</th>
                    <th className="hide-mobile">Owner</th>
                    <th className="w-[13%]">Server</th>
                  </tr>
                </thead>
                <tbody>
                  {tab === "all" && !query && (
                    <tr className={scope ? "" : "is-selected"} onClick={() => pick("")}>
                      <th>
                        <button type="button">Tất cả dự án</button>
                      </th>
                      <td />
                      <td className="hide-mobile" />
                      <td />
                    </tr>
                  )}
                  {found.map((project) => (
                    <tr key={project.id} className={scope === project.id ? "is-selected" : ""} onClick={() => pick(project.id)}>
                      <th title={project.name}>
                        <button type="button">{project.name}</button>
                      </th>
                      <td className="mono">{project.code}</td>
                      <td className="hide-mobile">{project.owner ?? "Chưa có"}</td>
                      <td>{project.servers}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="cluster">
                <span className="flex-1 text-muted">{found.length} dự án</span>
                {can("projects.edit") && (
                  <Link className="btn" to="/projects?new" onClick={onClose}>
                    Tạo dự án
                  </Link>
                )}
              </div>
            </>
          );
        }}
      </Loaded>
    </Dialog>
  );
}

const PLACES: Record<string, [string, string, IconName]> = {
  server: ["Server", "/servers/", "server"],
  project: ["Dự án", "/projects/", "folder"],
  asset: ["Thiết bị", "/assets/", "screen"],
};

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
  const navigate = useNavigate();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const query = useLater(text.trim(), 150);
  const hits = useQuery({
    queryKey: ["search", query],
    queryFn: () => api<SearchHit[]>("GET", `/search?q=${encodeURIComponent(query)}`),
    enabled: !!query,
    placeholderData: (previous) => (query ? previous : undefined),
  });
  const found = query ? (hits.data ?? []) : [];
  const go = (hit: SearchHit | undefined) => {
    if (!hit) return;
    client.removeQueries({ queryKey: ["search"] });
    onClose();
    void navigate(`${PLACES[hit.entity]?.[1] ?? "/"}${hit.id}`);
  };
  return (
    <Dialog title="Tìm kiếm" wide onClose={onClose}>
      <input
        className="input !h-10 !text-sm"
        type="search"
        autoFocus
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls="search-results"
        aria-activedescendant={found[at] ? `hit-${at}` : undefined}
        aria-label="Tìm tên, IP, VMID, dự án, owner"
        placeholder="Tên server, 10.20.20, VMID, mã dự án, tên owner"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setAt(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") go(found[at]);
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (!step || !found.length) return;
          event.preventDefault();
          const next = (at + step + found.length) % found.length;
          setAt(next);
          list.current?.querySelector(`#hit-${next}`)?.scrollIntoView({ block: "nearest" });
        }}
      />
      <div id="search-results" ref={list} role="listbox" aria-label="Kết quả" className="min-h-40">
        {found.map((hit, index) => (
          <div key={hit.id}>
            {found[index - 1]?.entity !== hit.entity && <h3 className="px-2.5 pt-2 pb-1">{PLACES[hit.entity]?.[0]}</h3>}
            <div
              id={`hit-${index}`}
              role="option"
              aria-selected={index === at}
              className={`list-item ${index === at ? "is-active" : ""}`}
              onMouseEnter={() => setAt(index)}
              onClick={() => go(hit)}
            >
              <Icon name={PLACES[hit.entity]?.[2] ?? "search"} />
              <b className="truncate">
                <Highlight text={hit.name} part={query} />
              </b>
              <span className="min-w-0 flex-1 truncate text-right text-muted">
                <Highlight text={hit.detail} part={query} />
              </span>
            </div>
          </div>
        ))}
        {!query && <p className="px-2.5 py-2 text-muted">Gõ một phần tên, IP hoặc VMID. Dùng ↑ ↓ để chọn, Enter để mở.</p>}
        {query && hits.isSuccess && !found.length && (
          <p className="px-2.5 py-2">
            Không tìm thấy "{query}". <span className="text-muted">Thử gõ ít ký tự hơn.</span>
          </p>
        )}
      </div>
    </Dialog>
  );
}

applyTheme();

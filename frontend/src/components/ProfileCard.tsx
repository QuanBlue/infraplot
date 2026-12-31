import { personLabel } from "../lib/people";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { Building2, Contact, Mail, Phone, ShieldCheck, ChevronRight, FolderKanban, Server, Monitor, type LucideIcon } from "lucide-react";
import { useProfileCard, useProfileDetail, type ProfileTarget } from "../api/queries";
import type { Profile } from "../api/types";
import { useI18n, useT } from "../lib/i18n";
import { assetStatuses, ENVIRONMENTS, projectRoleLabels, roleLabels, serverStatuses } from "../lib/labels";
import { useMe } from "../me";
import { Button, CopyButton, Dialog, Loaded, Status, Tabs } from "./ui";

type Trigger = ProfileTarget & { children?: ReactNode; name?: string | null; account?: string | null };

export function ProfileHover({ children, name, account, ...target }: Trigger) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [mode, setMode] = useState<"closed" | "hover" | "drawer">("closed");
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const close = () => {
    cancel();
    setMode("closed");
  };
  const leave = () => {
    cancel();
    timer.current = window.setTimeout(() => setMode((m) => (m === "hover" ? "closed" : m)), 180);
  };
  const show = () => {
    cancel();
    timer.current = window.setTimeout(() => setMode((m) => (m === "closed" ? "hover" : m)), 200);
  };
  const content = children ?? personLabel(account, name);
  if (!target.userId && !target.contactId) return account && name ? <span title={name}>{content}</span> : content;
  return (
    <>
      <span
        ref={anchor}
        className="person-trigger"
        tabIndex={0}
        aria-haspopup="dialog"
        title={account ? name ?? undefined : undefined}
        onMouseEnter={show}
        onMouseLeave={leave}
        onFocus={show}
        onBlur={leave}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
            setMode("drawer");
          }
        }}
      >
        {content}
      </span>
      {mode !== "closed" &&
        createPortal(
          <div
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {mode === "drawer" ? (
              <ProfileDrawer target={target} close={close} />
            ) : (
              <HoverPanel
                anchor={anchor}
                target={target}
                name={name}
                enter={cancel}
                leave={leave}
                close={close}
                expand={() => {
                  cancel();
                  setMode("drawer");
                }}
              />
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

function HoverPanel({
  anchor,
  target,
  name,
  enter,
  leave,
  close,
  expand,
}: {
  anchor: RefObject<HTMLSpanElement | null>;
  target: ProfileTarget;
  name?: string | null;
  enter: () => void;
  leave: () => void;
  close: () => void;
  expand: () => void;
}) {
  const t = useT();
  const card = useRef<HTMLDivElement>(null);
  const { data, isError } = useProfileCard(target, true);
  useLayoutEffect(() => {
    const el = card.current;
    const trigger = anchor.current;
    if (!el || !trigger) return;
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const { offsetHeight: height, offsetWidth: width } = el;
      const left = Math.min(rect.left, window.innerWidth - width - 8);
      const below = window.innerHeight - rect.bottom;
      const top = below >= height + 16 || below >= rect.top ? rect.bottom + 8 : rect.top - height - 8;
      el.style.left = Math.max(8, left) + "px";
      el.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, close]);
  return (
    <div
      className="person-popover"
      ref={card}
      role="dialog"
      aria-label={data?.name || name || t("Hồ sơ", "Profile")}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={enter}
      onBlur={leave}
    >
      {data ? (
        <>
          <Identity profile={data} />
          <footer className="flex flex-wrap items-center gap-2 border-t border-border p-3">
            <Button className="flex-1" variant="primary" onClick={expand}>
              {t("Xem hồ sơ", "View profile")}
            </Button>
          </footer>
        </>
      ) : (
        <p className="p-4 text-muted">{isError ? t("Không thể xem hồ sơ", "Profile unavailable") : t("Đang tải…", "Loading…")}</p>
      )}
    </div>
  );
}

function InfoRow({ icon: Icon, label, value, email }: { icon: LucideIcon; label: string; value?: string | null; email?: boolean }) {
  if (!value) return null;
  return (
    <div>
      <dt>
        <Icon />
        {label}
      </dt>
      <dd>
        {email ? <a href={`mailto:${value}`}>{value}</a> : <span>{value}</span>}
        <CopyButton small field={label} value={value} />
      </dd>
    </div>
  );
}

function Identity({ profile: p, detail = false }: { profile: Profile; detail?: boolean }) {
  const { t, lang } = useI18n();
  const [failed, setFailed] = useState(false);
  const globalRole = p.role && roleLabels(lang)[p.role][0];
  const projectRole = p.project_role && projectRoleLabels(lang)[p.project_role][0];
  const initials = p.name
    .trim()
    .split(/\s+/)
    .filter((_, i, parts) => !i || i === parts.length - 1)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const status = p.active ? t("Hoạt động", "Active") : t("Đã khóa", "Locked");
  const account = p.account || p.username;
  const avatarSrc =
    p.user_id && p.avatar_version > 0
      ? `/api/v1/users/${p.user_id}/avatar?v=${p.avatar_version}`
      : p.contact_id && p.contact_avatar_version > 0
        ? `/api/v1/contacts/${p.contact_id}/avatar?v=${p.contact_avatar_version}`
        : null;
  return (
    <div className="person-info">
      <div className="person-banner">{p.contact_kind === "team" && <span>{t("Nhóm", "Team")}</span>}</div>
      <div className="sticky top-0 z-10 flex gap-3 bg-surface px-4">
        <div className="person-avatar">
          {avatarSrc && !failed ? (
            <img alt="" src={avatarSrc} onError={() => setFailed(true)} />
          ) : (
            initials
          )}
        </div>
        <div className="min-w-0 flex-1 pt-2">
          <div className="person-value">
            <strong className="text-[16px]">{p.name}</strong>
            <CopyButton small field={t("Họ tên", "Full name")} value={p.name} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-muted">
            {account && (
              <div className="person-value">
                <span>@{account}</span>
                <CopyButton small field={t("Tên đăng nhập", "Username")} value={account} />
              </div>
            )}
            {detail && (
              <div className="person-value">
                <Status tone={p.active ? "ok" : "off"}>{status}</Status>
                <CopyButton small field={t("Trạng thái", "Status")} value={status} />
              </div>
            )}
          </div>
        </div>
      </div>
      <dl className="px-4 py-3">
        <InfoRow icon={Building2} label={t("Phòng ban", "Department")} value={p.department} />
        <InfoRow icon={Contact} label={t("Mã NV", "Employee code")} value={p.employee_code} />
        <InfoRow icon={Mail} label="Email" value={p.email} email />
        <InfoRow icon={Phone} label={t("Điện thoại", "Phone")} value={p.phone} />
        <InfoRow icon={ShieldCheck} label={t("Vai trò hệ thống", "Workspace role")} value={globalRole} />
        <InfoRow icon={FolderKanban} label={t("Vai trò dự án", "Project role")} value={projectRole} />
      </dl>
    </div>
  );
}

type Section = "projects" | "servers" | "assets";

function Related({ profile: p, close }: { profile: Profile; close: () => void }) {
  const { t, lang } = useI18n();
  const { can } = useMe();
  const [tab, setTab] = useState<Section>(
    p.projects.length ? "projects" : p.servers.length ? "servers" : p.can_view_assets && p.assets.length ? "assets" : "projects",
  );
  const roles = projectRoleLabels(lang);
  const contactRoles: Record<string, string> = {
    owner: "Owner",
    pm: "PM",
    infra_bo: t("BO hạ tầng", "Infra BO"),
    app_bo: t("BO ứng dụng", "App BO"),
    project_dev: t("Dev dự án", "Project dev"),
    deploy_dev: t("Dev triển khai", "Deploy dev"),
  };
  const items: [Section, string, number][] = [
    ["projects", t("Dự án", "Projects"), p.projects.length],
    ["servers", t("Server", "Servers"), p.servers.length],
  ];
  if (p.can_view_assets) items.push(["assets", t("Thiết bị", "Devices"), p.assets.length]);
  const active = tab === "assets" && !p.can_view_assets ? "projects" : tab;
  const Icon = { projects: FolderKanban, servers: Server, assets: Monitor }[active];
  const empty = {
    projects: t("Chưa có dự án liên quan", "No related projects"),
    servers: t("Chưa có server liên quan", "No related servers"),
    assets: t("Chưa có thiết bị được bàn giao", "No devices assigned"),
  };
  return (
    <section className="person-links">
      <Tabs label={t("Tài nguyên liên quan", "Related resources")} items={items} value={active} onChange={setTab} />
      <div role="tabpanel" key={active} className="person-resources">
        {!p[active].length && (
          <div className="person-empty">
            <Icon size={24} />
            {empty[active]}
          </div>
        )}
        {active === "projects" &&
          p.projects.map((project) => {
            const badges = new Set(project.contact_roles.map((role) => contactRoles[role]));
            if (project.member_role) badges.add(roles[project.member_role][0]);
            if (project.archived) badges.add(t("Đã lưu trữ", "Archived"));
            return (
              <Link key={project.id} to={`/projects/${project.id}`} onClick={close}>
                <Icon />
                <div>
                  <b>{project.name}</b>
                  <small>{project.code}</small>
                </div>
                <div className="person-badges">
                  {Array.from(badges, (label) => (
                    <span key={label}>{label}</span>
                  ))}
                </div>
                <ChevronRight />
              </Link>
            );
          })}
        {active === "servers" &&
          p.servers.map((s) => (
            <Link key={s.id} to={`/servers/${s.id}`} onClick={close}>
              <Icon />
              <div>
                <b>{s.name}</b>
                <small>
                  {[s.project_code, ENVIRONMENTS[s.environment], serverStatuses(lang)[s.status][0], s.primary_ip]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </div>
              <div className="person-badges">
                <span>{s.relation === "both" ? "Owner + BO" : s.relation === "owner" ? "Owner" : "BO"}</span>
              </div>
              <ChevronRight />
            </Link>
          ))}
        {active === "assets" &&
          p.assets.map((a) => (
            <Link key={a.id} to={can("assets.view") ? `/assets/${a.id}` : `/my-assets#${a.id}`} onClick={close}>
              <Icon />
              <div>
                <b>
                  {a.tag} · {a.asset_type}
                </b>
                <small>{[a.model, a.serial].filter(Boolean).join(" · ")}</small>
              </div>
              <div className="person-badges">
                <span>{assetStatuses(lang)[a.status][0]}</span>
              </div>
              <ChevronRight />
            </Link>
          ))}
      </div>
    </section>
  );
}

function ProfileDrawer({ target, close }: { target: ProfileTarget; close: () => void }) {
  const t = useT();
  const query = useProfileDetail(target);
  return (
    <Dialog title={t("Hồ sơ", "Profile")} onClose={close} className="person-dialog">
      <Loaded query={query}>
        {(p) => (
          <>
            <Identity profile={p} detail />
            <Related profile={p} close={close} />
          </>
        )}
      </Loaded>
    </Dialog>
  );
}

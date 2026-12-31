import { ProfileHover } from "../components/ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api/client";
import { useProjects, useServers } from "../api/queries";
import type { AuditEntry, ServerRow } from "../api/types";
import { CompletenessLabel, useCompletenessScores } from "../components/Completeness";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ProjectIcon } from "../components/ProjectIcon";
import { ServerAddressCell } from "../components/ServerAddresses";
import { ServerPanel, ServerStatusLabel, formatStorage, serverRoleIcon } from "../components/ServerPanel";
import { WorkList } from "../components/WorkList";
import "../components/overview.css";
import { Button, Empty, Loaded, Tabs } from "../components/ui";
import { formatBandwidthMbps, sumBandwidthMbps } from "../lib/bandwidth";
import { matches, number } from "../lib/format";
import { useT } from "../lib/i18n";
import { ENVIRONMENTS } from "../lib/labels";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

/** How many servers a project shows before linking to the full list. */
const PER_PROJECT = 30;

export function Overview() {
  const t = useT();
  const navigate = useNavigate();
  const { canEditServers } = useMe();
  const canViewHistory = canEditServers();
  const [scope] = useProjectScope();
  const servers = useServers();
  const projects = useProjects();
  const scores = useCompletenessScores();
  const [selectedTab, setTab] = useState("all");
  const tab = selectedTab === "changes" && !canViewHistory ? "all" : selectedTab;
  const changes = useQuery({
    queryKey: ["changes"],
    queryFn: () => api<AuditEntry[]>("GET", "/changes"),
    // Once fetched, keep the tab count current through the normal invalidation path.
    enabled: (query) => canViewHistory && (tab === "changes" || query.state.data !== undefined),
    staleTime: 15_000,
  });
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState("");
  const [byMissing, setByMissing] = useState(false);

  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const live = inScope.filter((server) => server.status !== "retired");
  const activeCount = live.filter((server) => server.status === "active").length;
  const totalCpu = live.reduce((sum, s) => sum + (s.cpu ?? 0), 0);
  const totalRam = live.reduce((sum, s) => sum + (s.ram_gb ?? 0), 0);
  const totalBandwidthMbps = sumBandwidthMbps(live);
  const totalDisk = live.reduce((sum, s) => sum + (s.disk_gb ?? 0), 0);
  const [storage, storageUnit] = totalDisk > 0 ? formatStorage(totalDisk).split(" ") : ["0", "GB"];
  const [bandwidth, bandwidthUnit] = formatBandwidthMbps(totalBandwidthMbps).split(" ");
  const activeProjectCount = scope ? 1 : (projects.data ?? []).filter((project) => !project.archived).length;
  const serversByProject = new Map<string, ServerRow[]>();
  for (const server of live) {
    if (!matches(query, server.name, server.ips, server.elastic_ip, server.vmid, server.owner, server.project, server.project_name)) continue;
    const rows = serversByProject.get(server.project_id);
    if (rows) rows.push(server);
    else serversByProject.set(server.project_id, [server]);
  }
  const filtering = !!query || tab !== "all";
  const groups = (projects.data ?? [])
    .filter((project) => !scope || project.id === scope)
    .map((project) => ({ project, servers: serversByProject.get(project.id) ?? [] }))
    .filter((group) => group.servers.length || (!filtering && !group.project.archived));
  if (byMissing) {
    const missing = (id: string) => scores.data?.[id]?.missing ?? 0;
    groups.sort((a, b) => missing(b.project.id) - missing(a.project.id));
  }
  const isOpen = (id: string) => opened[id] ?? (!!query || !!scope);
  const setAll = (value: boolean) => setOpened(Object.fromEntries(groups.map((group) => [group.project.id, value])));
  const current = inScope.find((server) => server.id === selected);
  const tree = [servers, projects].find((result) => !result.data && result.error)
    ?? (projects.data ? servers : projects);

  return (
    <>
      <div className="overview flex min-w-0 flex-[1_1_0] flex-col gap-3">
        <section className="proj-stats flex-none" aria-label={t("Tổng quan", "Overview")}>
          <WorkList scope={scope} servers={servers.data} projects={projects.data} />
          <div className="proj-stat">
            <div className="proj-stat__head">
              <span>{t("Server đang dùng", "Servers in use")}</span>
              <span className="proj-stat__icon"><Icon name="server" size={12} /></span>
            </div>
            {servers.data ? (
              <>
                <div className="proj-stat__val">{number(live.length)}</div>
                <div className="proj-stat__sub">{t(`${number(activeCount)} đang chạy`, `${number(activeCount)} running`)}</div>
              </>
            ) : <StatPlaceholder pending={servers.isPending} />}
          </div>
          <div className="proj-stat">
            <div className="proj-stat__head">
              <span>{t("Tài nguyên", "Compute footprint")}</span>
              <span className="proj-stat__icon">
                <Icon name="cpu" size={12} />
              </span>
            </div>
            {servers.data ? <div className="proj-stat__metrics">
              <div>
                <span className="proj-stat__val">{number(totalCpu)}</span>
                <span className="proj-stat__sub">vCPU</span>
              </div>
              <div>
                <span className="proj-stat__val">{number(totalRam)}</span>
                <span className="proj-stat__sub">GB RAM</span>
              </div>
              <div>
                <span className="proj-stat__val">{storage}</span>
                <span className="proj-stat__sub">{storageUnit} {t("lưu trữ", "storage")}</span>
              </div>
              {totalBandwidthMbps > 0 && (
                <div title={t("Tổng băng thông", "Total bandwidth")}>
                  <span className="proj-stat__val">{bandwidth}</span>
                  <span className="proj-stat__sub">
                    <span className="sr-only">{t("Băng thông", "Bandwidth")} </span>
                    {bandwidthUnit}
                  </span>
                </div>
              )}
            </div> : <StatPlaceholder pending={servers.isPending} />}
          </div>
          <Link className="proj-stat no-underline" to="/projects">
            <div className="proj-stat__head">
              <span>{t("Dự án", "Projects")}</span>
              <span className="proj-stat__icon"><Icon name="folder" size={12} /></span>
            </div>
            {projects.data ? <div className="proj-stat__val">{number(activeProjectCount)}</div> : <StatPlaceholder pending={projects.isPending} />}
          </Link>
        </section>

        <div className="panel flex min-w-0 flex-none flex-col gap-3 px-5 pt-3.5 pb-5 max-sm:px-3">

        <div className="flex flex-none flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <Tabs
              label={t("Tổng quan", "Overview")}
              value={tab}
              onChange={(value) => {
                setTab(value);
                setOpened({});
                if (value === "changes") setSelected("");
              }}
              items={[
                ["all", t("Tất cả", "All"), servers.data && live.length],
                ...(canViewHistory
                  ? [["changes", t("Lịch sử thay đổi", "Change history"), changes.data?.length] as [string, string, number?]]
                  : []),
              ]}
            />
          </div>
          {canEditServers(scope || undefined) && (
            <Link className="btn btn--primary btn--small flex-none" to="/servers/new">
              <Icon name="plus" size={13} />
              {t("Thêm server", "Add server")}
            </Link>
          )}
        </div>
        {tab === "changes" ? (
          <div className="table-scroll">
            <Loaded query={changes} skeleton="table">{(entries) => <History entries={entries} />}</Loaded>
          </div>
        ) : (
          <>
            <div className="cluster flex-none">
              <input
                className="input !w-[280px]"
                type="search"
                aria-label={t("Lọc cây dự án", "Filter project tree")}
                placeholder={t("Lọc dự án, server, IP, owner", "Filter projects, servers, IPs, owners")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {filtering && (
                <button type="button" className="link" onClick={() => (setQuery(""), setTab("all"))}>
                  {t("Xóa bộ lọc", "Clear filters")}
                </button>
              )}
              <div className="flex-1" />
              <Button small active={byMissing} onClick={() => setByMissing(!byMissing)}>
                {t("Thiếu nhiều thông tin trước", "Most missing first")}
              </Button>
              <Button small variant="quiet" onClick={() => setAll(true)}>
                {t("Mở hết", "Expand all")}
              </Button>
              <Button small variant="quiet" onClick={() => setAll(false)}>
                {t("Thu hết", "Collapse all")}
              </Button>
            </div>
            <Loaded query={{ data: servers.data && projects.data, error: tree.error, isPending: tree.isPending, refetch: tree.refetch }} skeleton="table">
              {() =>
                groups.length ? (
                  <div className="table-scroll">
                    <table className={`table min-w-[760px] ${current ? "is-compact" : ""}`}>
                      <thead>
                        <tr>
                          <th className="w-[25%]">{t("Dự án / Server", "Project / Server")}</th>
                          <th className="w-[24%]">IP</th>
                          <th className="col-func w-[13%]">{t("Chức năng", "Role")}</th>
                          <th className="col-env w-[10%]">{t("Môi trường", "Env")}</th>
                          <th className="col-own w-[13%]">Owner</th>
                          <th className="w-[15%]">{t("Trạng thái", "Status")}</th>
                        </tr>
                      </thead>
                      {groups.map(({ project, servers: rows }) => {
                        const open = isOpen(project.id);
                        const visible = open ? rows.slice(0, PER_PROJECT) : [];
                        return (
                          <tbody key={project.id}>
                            <tr
                              role="button"
                              tabIndex={0}
                              aria-expanded={open}
                              onClick={() => setOpened({ ...opened, [project.id]: !open })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setOpened({ ...opened, [project.id]: !open });
                                }
                              }}
                              className={`cursor-pointer select-none transition-colors ${
                                open
                                  ? "bg-subtle shadow-[inset_3px_0_0_var(--color-accent)] hover:bg-hover"
                                  : "bg-surface hover:bg-hover"
                              }`}
                            >
                              {/* The quick view hides the role, environment and owner columns. */}
                              <th colSpan={current ? 2 : 4} className="!py-2.5">
                                <div className="flex min-w-0 items-center gap-2">
                                  <Icon
                                    name="right"
                                    size={12}
                                    className={`flex-none text-muted transition-transform ${open ? "rotate-90 text-text" : ""}`}
                                  />
                                  <ProjectIcon project={project} size="xs" />
                                  <span className="truncate font-semibold text-[13px] text-text">{project.name}</span>
                                  <span className="mono rounded bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted">
                                    {project.code}
                                  </span>
                                  {project.category && <span className="tag hide-mobile !text-[11px]">{project.category}</span>}
                                  <Link
                                    to={`/projects/${project.id}?missing=1`}
                                    className="flex-none text-inherit no-underline"
                                    onClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => event.stopPropagation()}
                                  >
                                    <CompletenessLabel summary={scores.data?.[project.id]} />
                                  </Link>
                                </div>
                              </th>
                              <td className="col-own truncate text-[12.5px] text-muted">
                                <ProfileHover contactId={project.owner_id} projectId={project.id} name={project.owner || "—"} />
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <div className="flex items-center justify-end gap-1.5">
                                  <span className="proj-count-pill">{rows.length}</span>
                                  <Link
                                    to={`/projects/${project.id}`}
                                    title={t(`Mở dự án ${project.name}`, `Open ${project.name}`)}
                                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-text"
                                  >
                                    <Icon name="externalLink" size={12} />
                                  </Link>
                                </div>
                              </td>
                            </tr>
                            {open &&
                              (rows.length > 0 ? (
                                <>
                                  {visible.map((server) => (
                                    <ServerLine
                                      key={server.id}
                                      server={server}
                                      selected={server.id === selected}
                                      onPick={() => setSelected(server.id === selected ? "" : server.id)}
                                      onOpen={() => navigate(`/servers/${server.id}`)}
                                    />
                                  ))}
                                  {rows.length > PER_PROJECT && (
                                    <tr>
                                      <td colSpan={current ? 3 : 6} className="!py-2 !pl-9 text-left">
                                        <Link className="link text-[12px]" to={`/projects/${project.id}?tab=servers`}>
                                          {t(`Xem đủ ${rows.length} server trong dự án →`, `View all ${rows.length} servers in project →`)}
                                        </Link>
                                      </td>
                                    </tr>
                                  )}
                                </>
                              ) : (
                                <tr>
                                  <td colSpan={current ? 3 : 6} className="!py-2.5 !pl-9 text-[12.5px] text-muted">
                                    {t("Chưa có server nào.", "No servers yet.")}
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        );
                      })}
                    </table>
                  </div>
                ) : filtering ? (
                  <Empty title={t("Không có dự án hay server nào khớp", "No matching projects or servers")}>
                    <Button onClick={() => (setQuery(""), setTab("all"))}>{t("Xóa bộ lọc", "Clear filters")}</Button>
                  </Empty>
                ) : (
                  <Start />
                )
              }
            </Loaded>
          </>
        )}
        </div>
      </div>
      {current && <ServerPanel key={current.id} server={current} onClose={() => setSelected("")} />}
    </>
  );
}

function StatPlaceholder({ pending }: { pending: boolean }) {
  const t = useT();
  return pending
    ? <span role="status" className="skeleton my-2 w-1/2"><span className="sr-only">{t("Đang tải…", "Loading…")}</span></span>
    : <span className="proj-stat__sub">{t("Không tải được", "Unavailable")}</span>;
}

function ServerLine(props: {
  server: ServerRow;
  selected: boolean;
  onPick: () => void;
  onOpen: () => void;
}) {
  const { server } = props;
  return (
    <tr
      className={`cursor-pointer select-none bg-surface hover:bg-hover ${props.selected ? "is-selected" : ""}`}
      onClick={props.onPick}
      onDoubleClick={props.onOpen}
    >
      <th title={server.name} className="!pl-7">
        <span className="inline-flex items-center gap-2 border-l-2 border-border pl-3 font-medium">
          <Icon name={serverRoleIcon(server.role)} size={14} className="flex-none text-muted" />
          <span className="truncate">{server.name}</span>
        </span>
      </th>
      <ServerAddressCell server={server} />
      <td className="col-func text-muted">{server.role}</td>
      <td className="col-env">
        <span className="tag">{ENVIRONMENTS[server.environment]}</span>
      </td>
      <td className="col-own">
        <ProfileHover contactId={server.owner_id} projectId={server.project_id} name={server.owner} />
      </td>
      <td>
        <ServerStatusLabel server={server} />
      </td>
    </tr>
  );
}

/** First steps for an empty installation. */
function Start() {
  const t = useT();
  const { canEditServers } = useMe();
  if (!canEditServers()) {
    return (
      <Empty title={t("Bạn chưa được thêm vào dự án nào", "You haven't been added to any projects")}>
        {t("Nhờ quản trị viên thêm bạn vào dự án cần xem.", "Ask an administrator to add you to the projects you need.")}
      </Empty>
    );
  }
  return (
    <Empty title={t("Chưa có dữ liệu", "No data yet")}>
      <span>{t("Làm lần lượt ba bước này, mỗi bước chỉ vài phút.", "Follow these three quick steps to get started.")}</span>
      <div className="cluster justify-center">
        <Link className="btn" to="/lists">
          {t("1. Tạo danh mục", "1. Set up catalogs")}
        </Link>
        <Link className="btn" to="/projects?new">
          {t("2. Tạo dự án", "2. Create a project")}
        </Link>
        <Link className="btn btn--primary" to="/servers/new">
          {t("3. Thêm server", "3. Add a server")}
        </Link>
      </div>
    </Empty>
  );
}

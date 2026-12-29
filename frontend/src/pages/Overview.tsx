import { ProfileHover } from "../components/ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects, useServers } from "../api/queries";
import type { AuditEntry, ServerRow } from "../api/types";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ProjectIcon } from "../components/ProjectIcon";
import { ServerPanel, ServerStatusLabel, formatStorage, serverRoleIcon } from "../components/ServerPanel";
import { Button, Empty, Loaded, Status, Tabs } from "../components/ui";
import { formatBandwidthMbps, sumBandwidthMbps } from "../lib/bandwidth";
import { matches, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { ENVIRONMENTS, issueLabels } from "../lib/labels";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

/** How many servers a project shows before linking to the full list. */
const PER_PROJECT = 30;
const ISSUE_KINDS = ["not_reviewed", "no_ports", "retired_with_ip", "inactive_contact"] as const;

export function Overview() {
  const { lang, t } = useI18n();
  const navigate = useNavigate();
  const issueMap = issueLabels(lang);
  const { can, canEditServers } = useMe();
  const [scope] = useProjectScope();
  const servers = useServers();
  const projects = useProjects();
  const issues = useIssues();
  const changes = useQuery({
    queryKey: ["changes"],
    queryFn: () => api<AuditEntry[]>("GET", "/changes"),
    enabled: can("servers.edit"),
  });
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState("");

  const byServer = useMemo(() => {
    const map = new Map<string, NonNullable<typeof issues.data>>();
    for (const issue of issues.data ?? []) {
      if (issue.entity === "server") map.set(issue.id, [...(map.get(issue.id) ?? []), issue]);
    }
    return map;
  }, [issues.data]);

  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const live = inScope.filter((server) => server.status !== "retired");
  const activeCount = live.filter((server) => server.status === "active").length;
  const totalCpu = live.reduce((sum, s) => sum + (s.cpu ?? 0), 0);
  const totalRam = live.reduce((sum, s) => sum + (s.ram_gb ?? 0), 0);
  const totalBandwidthMbps = sumBandwidthMbps(live);
  const totalDisk = live.reduce((sum, s) => sum + (s.disk_gb ?? 0), 0);
  const activeProjectCount = scope ? 1 : (projects.data ?? []).filter((project) => !project.archived).length;
  const withIssue = (kind: string) => inScope.filter((server) => byServer.get(server.id)?.some((issue) => issue.issue === kind));
  const shown = (tab === "all" ? live : withIssue(tab)).filter((server) =>
    matches(query, server.name, server.ips, server.elastic_ip, server.vmid, server.owner, server.project, server.project_name),
  );
  const filtering = !!query || tab !== "all";
  const groups = (projects.data ?? [])
    .filter((project) => !scope || project.id === scope)
    .map((project) => ({ project, servers: shown.filter((server) => server.project_id === project.id) }))
    .filter((group) => group.servers.length || (!filtering && !group.project.archived));
  const isOpen = (id: string) => opened[id] ?? (!!query || !!scope);
  const setAll = (value: boolean) => setOpened(Object.fromEntries(groups.map((group) => [group.project.id, value])));
  const current = inScope.find((server) => server.id === selected);
  const vulnerabilityIssues = (issues.data ?? []).filter((issue) => issue.entity === "vulnerability" && (!scope || issue.project_id === scope));
  const needsWork = inScope.filter((server) => byServer.has(server.id)).length + vulnerabilityIssues.length;
  const firstIssueKind = ISSUE_KINDS.find((kind) => withIssue(kind).length > 0) ?? (vulnerabilityIssues.length ? "vulnerabilities" : undefined);

  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-[1_1_0] flex-col gap-3">
        {/* 4-Column Compact Brand KPI Strip */}
        {servers.data && projects.data && (
          <div className="proj-stats proj-stats--brand flex-none">
            <button
              type="button"
              onClick={() => {
                setTab("all");
                setOpened({});
              }}
              className="proj-stat cursor-pointer text-left"
            >
              <div className="proj-stat__head">
                <span>{t("Server đang dùng", "Active servers")}</span>
                <span className="proj-stat__icon">
                  <Icon name="server" size={12} />
                </span>
              </div>
              <div className="proj-stat__val">{number(live.length)}</div>
              <div className="proj-stat__sub">
                {t(`${number(activeCount)} đang chạy`, `${number(activeCount)} running`)}
              </div>
            </button>

            <Link to="/projects" className="proj-stat text-inherit no-underline">
              <div className="proj-stat__head">
                <span>{t("Dự án", "Projects")}</span>
                <span className="proj-stat__icon">
                  <Icon name="folder" size={12} />
                </span>
              </div>
              <div className="proj-stat__val">{number(activeProjectCount)}</div>
              <div className="proj-stat__sub">{t("Đang hoạt động", "Active workspace")}</div>
            </Link>

            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Tổng tài nguyên", "Compute footprint")}</span>
                <span className="proj-stat__icon">
                  <Icon name="cpu" size={12} />
                </span>
              </div>
              <div className="proj-stat__val">
                {totalCpu > 0 ? (
                  <>
                    {number(totalCpu)}
                    <span className="ml-1 text-[12px] font-medium opacity-75">vCPU</span>
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="proj-stat__sub">
                {totalRam > 0 && <span>{number(totalRam)} GB RAM · </span>}
                {totalDisk > 0 && <span>{formatStorage(totalDisk)} · </span>}
                <span className="whitespace-nowrap" title={t("Tổng băng thông", "Total bandwidth")}>{formatBandwidthMbps(totalBandwidthMbps)}</span>
              </div>
            </div>

            <button
              type="button"
              disabled={!firstIssueKind}
              onClick={() => {
                if (firstIssueKind) {
                  setTab(firstIssueKind);
                  setOpened({});
                  if (firstIssueKind === "vulnerabilities") setSelected("");
                }
              }}
              className={`proj-stat text-left ${firstIssueKind ? "cursor-pointer" : "cursor-default"}`}
            >
              <div className="proj-stat__head">
                <span>{t("Cần xử lý", "Needs attention")}</span>
                <span className={`proj-stat__icon ${needsWork > 0 ? "proj-stat__icon--warn" : "proj-stat__icon--ok"}`}>
                  <Icon name={needsWork > 0 ? "warning" : "check"} size={12} />
                </span>
              </div>
              <div className={`proj-stat__val ${needsWork > 0 ? "text-warn" : "text-ok"}`}>{number(needsWork)}</div>
              <div className="proj-stat__sub">
                {needsWork > 0
                  ? t("Bấm để xem việc cần xử lý", "Click to view issues")
                  : t("Tất cả hệ thống ổn định", "All systems healthy")}
              </div>
            </button>
          </div>
        )}

        {/* Elevated Workspace Table Card */}
        <div className="panel panel--fill flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-5 pt-3.5 pb-5">

        <div className="flex flex-none flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <Tabs
              label={t("Lọc theo việc cần xử lý", "Filter by issues")}
              value={tab}
              onChange={(value) => {
                setTab(value);
                setOpened({});
                if (value === "changes" || value === "vulnerabilities") setSelected("");
              }}
              items={[
                ["all", servers.data ? t(`Tất cả (${live.length})`, `All (${live.length})`) : t("Tất cả", "All")],
                ...ISSUE_KINDS
                  .map((kind) => [kind, withIssue(kind).length] as const)
                  .filter(([kind, count]) => count || kind === tab)
                  .map(([kind, count]) => [kind, `${issueMap[kind]} (${count})`] as [string, string]),
                ...(vulnerabilityIssues.length || tab === "vulnerabilities"
                  ? [["vulnerabilities", `${t("Lỗ hổng ATTT", "Vulnerabilities")} (${vulnerabilityIssues.length})`] as [string, string]]
                  : []),
                ...(changes.data?.length || tab === "changes"
                  ? ([
                      [
                        "changes",
                        changes.data
                          ? t(`Lịch sử thay đổi (${changes.data.length})`, `Change history (${changes.data.length})`)
                          : t("Lịch sử thay đổi", "Change history"),
                      ],
                    ] as [string, string][])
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
        {tab === "vulnerabilities" ? (
          <div className="table-scroll scroll-hover">
            {vulnerabilityIssues.length === 0 && <Empty title={t("Không có cảnh báo lỗ hổng ATTT", "No vulnerability alerts")} />}
            {vulnerabilityIssues.map((issue) => (
              <Link key={`${issue.id}-${issue.issue}`} to={`/vulnerabilities/${issue.id}`} className="list-item">
                <Icon name="shield" size={15} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{issue.name}</div>
                  <div className="truncate text-muted">{[issue.project, issue.owner, issue.detail].filter(Boolean).join(" · ")}</div>
                </div>
                <Status tone={issue.issue === "vuln_overdue" ? "error" : "warn"}>{issueMap[issue.issue] ?? issue.issue}</Status>
              </Link>
            ))}
          </div>
        ) : tab === "changes" ? (
          <div className="table-scroll scroll-hover">
            <Loaded query={changes}>{(entries) => <History entries={entries} />}</Loaded>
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
              <Button small variant="quiet" onClick={() => setAll(true)}>
                {t("Mở hết", "Expand all")}
              </Button>
              <Button small variant="quiet" onClick={() => setAll(false)}>
                {t("Thu hết", "Collapse all")}
              </Button>
            </div>
            <Loaded query={servers.data && projects.data ? servers : projects.data ? servers : { ...projects, data: undefined }}>
              {() =>
                groups.length ? (
                  <div className="table-scroll scroll-hover">
                    <table className={`table min-w-[760px] ${current ? "is-compact" : ""}`}>
                      <thead>
                        <tr>
                          <th className="w-[29%]">{t("Dự án / Server", "Project / Server")}</th>
                          <th className="w-[14%]">IP / VIP</th>
                          <th className="col-func w-[13%]">{t("Chức năng", "Role")}</th>
                          <th className="col-env w-[10%]">{t("Môi trường", "Env")}</th>
                          <th className="col-own w-[13%]">Owner</th>
                          <th className="col-iss w-[12%]">{t("Cần xử lý", "Attention")}</th>
                          <th className="w-[9%]">{t("Trạng thái", "Status")}</th>
                        </tr>
                      </thead>
                      {groups.map(({ project, servers: rows }) => {
                        const open = isOpen(project.id);
                        const visible = open ? rows.slice(0, PER_PROJECT) : [];
                        const broken = rows.filter((server) => byServer.has(server.id)).length;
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
                              <th colSpan={4} className="!py-2.5">
                                <div className="flex min-w-0 items-center gap-2">
                                  <Icon
                                    name="right"
                                    size={12}
                                    className={`flex-none text-muted transition-transform ${open ? "rotate-90 text-text" : ""}`}
                                  />
                                  <ProjectIcon project={project} size="xs" />
                                  <span className="truncate font-semibold text-[13px] text-text">{project.name}</span>
                                  <span className="mono rounded bg-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-muted">
                                    {project.code}
                                  </span>
                                  {project.category && <span className="tag hide-mobile !text-[10.5px]">{project.category}</span>}
                                </div>
                              </th>
                              <td className="col-own truncate text-[12.5px] text-muted">
                                <ProfileHover contactId={project.owner_id} projectId={project.id} name={project.owner || "—"} />
                              </td>
                              <td className="col-iss">
                                {broken > 0 && (
                                  <Status tone="warn">
                                    {t(`${broken} server`, `${broken} ${broken === 1 ? "server" : "servers"}`)}
                                  </Status>
                                )}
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
                                      issue={byServer.get(server.id)?.map((issue) => issueMap[issue.issue]).join(", ")}
                                      selected={server.id === selected}
                                      onPick={() => setSelected(server.id === selected ? "" : server.id)}
                                      onOpen={() => navigate(`/servers/${server.id}`)}
                                    />
                                  ))}
                                  {rows.length > PER_PROJECT && (
                                    <tr>
                                      <td colSpan={7} className="!py-2 !pl-9 text-left">
                                        <Link className="link text-[12px]" to={`/projects/${project.id}?tab=servers`}>
                                          {t(`Xem đủ ${rows.length} server trong dự án →`, `View all ${rows.length} servers in project →`)}
                                        </Link>
                                      </td>
                                    </tr>
                                  )}
                                </>
                              ) : (
                                <tr>
                                  <td colSpan={7} className="!py-2.5 !pl-9 text-[12.5px] text-muted">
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
      {current && <ServerPanel key={current.id} server={current} issues={byServer.get(current.id) ?? []} onClose={() => setSelected("")} />}
    </>
  );
}

function ServerLine(props: {
  server: ServerRow;
  issue: string | undefined;
  selected: boolean;
  onPick: () => void;
  onOpen: () => void;
}) {
  const { server, issue } = props;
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
      <td className="mono">
        <div className="flex items-center gap-1.5">
          <span className="truncate">{server.primary_ip || "—"}</span>
          {server.vip_ip && (
            <span className="tag !px-1 !py-0 !text-[10px]" title={`VIP: ${server.vip_ip}`}>
              VIP
            </span>
          )}
          {server.elastic_ip && (
            <span className="tag !px-1 !py-0 !text-[10px]" title={`Elastic IP: ${server.elastic_ip}`}>
              EIP
            </span>
          )}
        </div>
      </td>
      <td className="col-func text-muted">{server.role}</td>
      <td className="col-env">
        <span className="tag">{ENVIRONMENTS[server.environment]}</span>
      </td>
      <td className="col-own">
        <ProfileHover contactId={server.owner_id} projectId={server.project_id} name={server.owner} />
      </td>
      <td className="col-iss" title={issue}>
        {issue && <Status tone="warn">{issue}</Status>}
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

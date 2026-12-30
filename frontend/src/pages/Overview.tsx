import { ProfileHover } from "../components/ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects, useServers } from "../api/queries";
import type { AuditEntry, ServerRow } from "../api/types";
import { CompletenessScore, useCompletenessScores } from "../components/Completeness";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ProjectIcon } from "../components/ProjectIcon";
import { ServerAddressCell } from "../components/ServerAddresses";
import { ServerPanel, ServerStatusLabel, formatStorage, serverRoleIcon } from "../components/ServerPanel";
import { WorkList, WorkListSkeleton } from "../components/WorkList";
import "../components/overview.css";
import { Button, Empty, Loaded, Status, Tabs } from "../components/ui";
import { formatBandwidthMbps, sumBandwidthMbps } from "../lib/bandwidth";
import { matches, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { ENVIRONMENTS, issueLabels } from "../lib/labels";
import { useProjectScope } from "../lib/store";
import { workGroups } from "../lib/worklist";
import { useMe } from "../me";

/** How many servers a project shows before linking to the full list. */
const PER_PROJECT = 30;
const ISSUE_KINDS = ["not_reviewed", "no_ports", "retired_with_ip", "inactive_contact"] as const;

export function Overview() {
  const { lang, t } = useI18n();
  const navigate = useNavigate();
  const issueMap = issueLabels(lang);
  const { canEditServers, canManageProject } = useMe();
  const canViewHistory = canEditServers();
  const [scope] = useProjectScope();
  const servers = useServers();
  const projects = useProjects();
  const issues = useIssues();
  const scores = useCompletenessScores();
  const changes = useQuery({
    queryKey: ["changes"],
    queryFn: () => api<AuditEntry[]>("GET", "/changes"),
    enabled: canViewHistory,
  });
  const [selectedTab, setTab] = useState("all");
  const tab = selectedTab === "changes" && !canViewHistory ? "all" : selectedTab;
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState("");
  const [byScore, setByScore] = useState(false);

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
  if (byScore) {
    // Projects without a score have nothing to fill in, so they go last.
    const scoreOf = (id: string) => scores.data?.[id]?.score ?? Infinity;
    groups.sort((a, b) => {
      const [left, right] = [scoreOf(a.project.id), scoreOf(b.project.id)];
      return left === right ? 0 : left - right;
    });
  }
  const isOpen = (id: string) => opened[id] ?? (!!query || !!scope);
  const setAll = (value: boolean) => setOpened(Object.fromEntries(groups.map((group) => [group.project.id, value])));
  const current = inScope.find((server) => server.id === selected);
  const vulnerabilityIssues = (issues.data ?? []).filter((issue) => issue.entity === "vulnerability" && (!scope || issue.project_id === scope));
  const work = workGroups(
    (issues.data ?? []).filter((issue) => !scope || issue.project_id === scope),
    { servers: servers.data ?? [], projects: projects.data ?? [], access: { canEditServers, canManageProject }, lang },
  );

  // Show everything at once, so the list on top does not push the rest down when it arrives.
  if (issues.isPending || servers.isPending || projects.isPending) {
    return <div className="overview min-w-0 flex-[1_1_0]"><WorkListSkeleton /></div>;
  }

  return (
    <>
      <div className="overview flex min-w-0 flex-[1_1_0] flex-col gap-3">
        {!(projects.data?.length === 0 && !issues.data?.length) && (
          <Loaded query={issues}>{() => <WorkList groups={work} />}</Loaded>
        )}

        {servers.data && projects.data && (
          <p className="overview-facts flex-none">
            <span><b>{number(live.length)}</b> {t(`server đang dùng, ${number(activeCount)} đang chạy`, `servers in use, ${number(activeCount)} running`)}</span>
            <Link className="link" to="/projects"><b>{number(activeProjectCount)}</b> {t("dự án", activeProjectCount === 1 ? "project" : "projects")}</Link>
            {totalCpu > 0 && <span><b>{number(totalCpu)}</b> vCPU</span>}
            {totalRam > 0 && <span><b>{number(totalRam)}</b> GB RAM</span>}
            {totalDisk > 0 && <span><b>{formatStorage(totalDisk)}</b> {t("lưu trữ", "storage")}</span>}
            {totalBandwidthMbps > 0 && <span><b>{formatBandwidthMbps(totalBandwidthMbps)}</b> {t("băng thông", "bandwidth")}</span>}
          </p>
        )}

        <div className="panel flex min-w-0 flex-none flex-col gap-3 px-5 pt-3.5 pb-5 max-sm:px-3">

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
                ["all", t("Tất cả", "All"), servers.data && live.length],
                ...ISSUE_KINDS
                  .map((kind) => [kind, withIssue(kind).length] as const)
                  .filter(([kind, count]) => count || kind === tab)
                  .map(([kind, count]): [string, string, number] => [kind, issueMap[kind] ?? kind, count]),
                ...(vulnerabilityIssues.length || tab === "vulnerabilities"
                  ? [["vulnerabilities", t("Lỗ hổng ATTT", "Vulnerabilities"), vulnerabilityIssues.length] as [string, string, number]]
                  : []),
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
              <Button small active={byScore} onClick={() => setByScore(!byScore)}>
                {t("Dữ liệu thiếu nhiều trước", "Least complete first")}
              </Button>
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
                          <th className="w-[25%]">{t("Dự án / Server", "Project / Server")}</th>
                          <th className="w-[16%]">IP</th>
                          <th className="col-func w-[13%]">{t("Chức năng", "Role")}</th>
                          <th className="col-env w-[10%]">{t("Môi trường", "Env")}</th>
                          <th className="col-own w-[13%]">Owner</th>
                          <th className="col-iss w-[12%]">{t("Cần xử lý", "Attention")}</th>
                          <th className="w-[11%]">{t("Trạng thái", "Status")}</th>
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
                                  <span className="hide-mobile flex-1" />
                                  <Link
                                    to={`/projects/${project.id}?missing=1`}
                                    className="flex-none text-inherit no-underline"
                                    onClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => event.stopPropagation()}
                                  >
                                    <CompletenessScore summary={scores.data?.[project.id]} />
                                  </Link>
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
                                      <td colSpan={current ? 4 : 7} className="!py-2 !pl-9 text-left">
                                        <Link className="link text-[12px]" to={`/projects/${project.id}?tab=servers`}>
                                          {t(`Xem đủ ${rows.length} server trong dự án →`, `View all ${rows.length} servers in project →`)}
                                        </Link>
                                      </td>
                                    </tr>
                                  )}
                                </>
                              ) : (
                                <tr>
                                  <td colSpan={current ? 4 : 7} className="!py-2.5 !pl-9 text-[12.5px] text-muted">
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
      <ServerAddressCell server={server} />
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

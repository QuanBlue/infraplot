import { ProfileHover } from "../components/ProfileCard";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, exportReport } from "../api/client";
import { useContacts, useIssues, useRefresh, useServers } from "../api/queries";
import type { BulkChange, FileFormat, ProjectServerGroup, ServerGroupInput, ServerRow } from "../api/types";
import { Icon, type IconName } from "../components/Icon";
import { Picker } from "../components/Picker";
import { ServerPanel, ServerStatusLabel, formatStorage, serverRoleIcon } from "../components/ServerPanel";
import { ServiceTags } from "../components/ServiceTagsInput";
import { toast } from "../components/toast";
import { ActionButton, Button, Dialog, Dropdown, Empty, ExportMenu, Form, IconButton, Loaded, Pagination, Popover, SelectField, SortTh, usePagination, useSort } from "../components/ui";
import { formatBandwidthMbps, serverBandwidthLabel, serverBandwidthMbps, sumBandwidthMbps } from "../lib/bandwidth";
import { matches, number } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { ENVIRONMENTS, serverStatuses } from "../lib/labels";
import { usePreference, useProjectScope } from "../lib/store";
import { useMe } from "../me";

const COLUMNS = [
  ["specs", "Cấu hình", "Specs"],
  ["vmid", "VMID", "VMID"],
  ["proj", "Dự án", "Project"],
  ["func", "Chức năng", "Role"],
  ["services", "Dịch vụ", "Services"],
  ["env", "Môi trường", "Environment"],
  ["bo", "BO", "BO"],
] as const;
const EXPORT_FIELDS = [
  ["name", "Tên", "Name"],
  ["primary_ip", "IP", "IP"],
  ["ips", "Tất cả IP", "All IPs"],
  ["ports", "Port", "Ports"],
  ["services", "Dịch vụ chạy", "Running services"],
  ["vmid", "VMID", "VMID"],
  ["source", "Nguồn", "Source"],
  ["project", "Mã dự án", "Project code"],
  ["project_name", "Dự án", "Project"],
  ["role", "Chức năng", "Role"],
  ["environment", "Môi trường", "Environment"],
  ["owner", "Owner", "Owner"],
  ["bo", "BO", "BO"],
  ["status", "Trạng thái", "Status"],
  ["note", "Ghi chú", "Note"],
] as const;

const K8S_ROLE = /\b(kubernetes|k8s)\b/i;

export function Servers({ projectId }: { projectId?: string } = {}) {
  const { lang, t } = useI18n();
  const navigate = useNavigate();
  const statuses = serverStatuses(lang);
  const { canEditServers } = useMe();
  const servers = useServers();
  const issues = useIssues();
  const [globalScope] = useProjectScope();
  const embedded = !!projectId;
  const scope = projectId ?? globalScope;
  const editable = canEditServers(scope || undefined);
  const [params, setParams] = useSearchParams();
  const [localFilters, setLocalFilters] = useState({ q: "", env: "", status: "", owner: "", issue: "" });
  const [hidden, setHidden] = usePreference("hidden-columns");
  const [grouped, setGrouped] = usePreference("group-servers");
  const [groupByRole, setGroupByRole] = useState(embedded);
  const [collapsedRoles, setCollapsedRoles] = useState<Set<string>>(() => new Set());
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [manageGroupsOpen, setManageGroupsOpen] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState("");
  const [bulk, setBulk] = useState<"owner_id" | "bo_id" | "status" | null>(null);
  const refresh = useRefresh();
  const queryClient = useQueryClient();

  const projectGroupsQuery = useQuery({
    queryKey: ["project-server-groups", projectId],
    queryFn: () => api<ProjectServerGroup[]>("GET", `/projects/${projectId}/server-groups`),
    enabled: !!projectId,
  });
  const projectGroups = projectGroupsQuery.data ?? [];

  const assignServerGroup = async (serverId: string, nextGroupId: string) => {
    await api("PATCH", `/servers/${serverId}/group`, { server_group_id: nextGroupId || null });
    await refresh();
    toast(t("Đã cập nhật nhóm server", "Server group updated"));
  };

  const toggleRole = (role: string) =>
    setCollapsedRoles((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });

  // Filters live in the address on standalone /servers, and in local state when embedded inside a Project tab.
  const get = (key: keyof typeof localFilters) => (embedded ? localFilters[key] : params.get(key) ?? "");
  const set = (key: keyof typeof localFilters, value: string) => {
    if (embedded) {
      setLocalFilters((prev) => ({ ...prev, [key]: value }));
    } else {
      const next = new URLSearchParams(params);
      if (value) next.set(key, value);
      else next.delete(key);
      setParams(next, { replace: true });
    }
    paged.setPage(0);
  };
  const clearFilters = () => {
    if (embedded) setLocalFilters({ q: "", env: "", status: "", owner: "", issue: "" });
    else setParams({}, { replace: true });
    paged.setPage(0);
  };
  const resetToAll = () => {
    if (embedded) setLocalFilters((prev) => ({ q: prev.q, env: "", status: "", owner: "", issue: "" }));
    else setParams(filters.q ? { q: filters.q } : {}, { replace: true });
    paged.setPage(0);
  };
  const filters = { q: get("q"), env: get("env"), status: get("status"), owner: get("owner"), issue: get("issue") };
  const filtered = Object.values(filters).some(Boolean);

  const troubled = useMemo(
    () => new Set((issues.data ?? []).filter((issue) => issue.entity === "server").map((issue) => issue.id)),
    [issues.data],
  );
  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const found = inScope.filter(
    (server) =>
      (!filters.env || server.environment === filters.env) &&
      // Retired servers stay out of the way until someone asks for them.
      (filters.status ? server.status === filters.status : server.status !== "retired" || !!filters.q) &&
      (!filters.owner || server.owner_id === filters.owner) &&
      (!filters.issue || troubled.has(server.id)) &&
      matches(filters.q, server.name, server.ips, server.elastic_ip, server.vmid, server.owner, server.bo, server.role, server.services, server.note),
  );
  const group = grouped === "1" && !scope;
  const { sorted, sort, toggle: toggleSort } = useSort(
    found,
    (server, key: "name" | "ip" | "vmid" | "project" | "role" | "env" | "owner" | "bo" | "status" | "bandwidth") => {
      switch (key) {
        case "name":
          return server.name;
        case "ip":
          return server.primary_ip;
        case "bandwidth":
          return serverBandwidthMbps(server);
        case "vmid":
          return server.vmid;
        case "project":
          return server.project_name;
        case "role":
          return server.role;
        case "env":
          return ENVIRONMENTS[server.environment];
        case "owner":
          return server.owner;
        case "bo":
          return server.bo;
        case "status":
          return statuses[server.status][0];
      }
    },
  );
  const ordered = group
    ? [...sorted].sort((a, b) => a.project_name.localeCompare(b.project_name, lang) || (sort ? 0 : a.name.localeCompare(b.name, lang)))
    : sorted;
  const paged = usePagination(ordered, 25);
  const rows = paged.items;
  const groupedByRole = useMemo(() => {
    type Bucket = { key: string; name: string; icon: IconName; note?: string; custom: boolean; order: number; servers: ServerRow[] };
    const map = new Map<string, Bucket>();

    // Seed custom groups defined for this project (in user's sort order)
    projectGroups.forEach((g, idx) => {
      map.set(`custom:${g.id}`, {
        key: `custom:${g.id}`,
        name: g.name,
        icon: (g.icon as IconName) || "server",
        note: g.note || undefined,
        custom: true,
        order: g.sort_order * 100 + idx,
        servers: [],
      });
    });

    for (const s of sorted) {
      if (s.server_group_id && map.has(`custom:${s.server_group_id}`)) {
        map.get(`custom:${s.server_group_id}`)!.servers.push(s);
        continue;
      }
      const roleName = K8S_ROLE.test(s.role ?? "") ? "Kubernetes" : s.role || t("Khác", "Other");
      const key = `role:${roleName}`;
      const existing = map.get(key);
      if (existing) existing.servers.push(s);
      else {
        map.set(key, {
          key,
          name: roleName,
          icon: serverRoleIcon(roleName),
          custom: false,
          order: 1_000_000,
          servers: [s],
        });
      }
    }

    return [...map.values()]
      .filter((b) => b.servers.length > 0 || (b.custom && !filtered))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, lang));
  }, [sorted, projectGroups, filtered, lang, t]);
  const owners = [...new Map(inScope.map((server) => [server.owner_id, server.owner]))].sort((a, b) => a[1].localeCompare(b[1], lang));
  const selectable = found.filter((server) => canEditServers(server.project_id));
  const chosen = selectable.filter((server) => checked.has(server.id));
  const current = inScope.find((server) => server.id === selected);
  const visibleColumns = embedded ? COLUMNS.filter(([key]) => key !== "proj") : COLUMNS;
  const effectiveHidden = embedded ? `${hidden} proj`.trim() : hidden;
  const addServerUrl = projectId ? `/servers/new?project=${projectId}` : "/servers/new";

  const liveInScope = inScope.filter((s) => s.status !== "retired");
  const activeCount = liveInScope.filter((s) => s.status === "active").length;
  const maintCount = liveInScope.filter((s) => s.status === "maintenance").length;
  const issueCount = liveInScope.filter((s) => troubled.has(s.id)).length;
  const totalCpu = found.reduce((sum, s) => sum + (s.cpu ?? 0), 0);
  const totalRam = found.reduce((sum, s) => sum + (s.ram_gb ?? 0), 0);
  const totalBandwidthMbps = sumBandwidthMbps(found);
  const totalDisk = found.reduce((sum, s) => sum + (s.disk_gb ?? 0), 0);

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (!next.delete(id)) next.add(id);
    setChecked(next);
  };
  const save = (format: FileFormat, list: ServerRow[]) =>
    exportReport(
      {
        format,
        ids: list.map((server) => server.id),
        definition: {
          dataset: "servers",
          columns: EXPORT_FIELDS.map(([field, vi, en]) => ({ field, title: t(vi, en) })),
          filters: [],
          split_by: null,
        },
      },
      t("Danh sách server", "Server list"),
    ).then(() => toast(t(`Đã xuất ${list.length} server`, `Exported ${list.length} ${list.length === 1 ? "server" : "servers"}`)));

  const content = (
    <div className={embedded ? "profile-card min-w-0 flex-1" : "panel panel--fill flex min-w-0 flex-[1_1_0] flex-col gap-3 px-4 py-3.5"}>
      <div className={embedded ? "profile-card__head flex-wrap" : "cluster"}>
        {embedded ? (
          <div className="flex items-center gap-2">
            <h2>{t("Danh sách server", "Servers")}</h2>
            {servers.data && <span className="proj-count-pill">{found.length}</span>}
          </div>
        ) : (
          <>
            <h1>{t("Server", "Servers")}</h1>
            <span className="flex-1 text-muted">
              {servers.data && t(`${found.length} server`, `${found.length} ${found.length === 1 ? "server" : "servers"}`)}
            </span>
          </>
        )}
        <div className="cluster">
          {editable && (
            <Link className={embedded ? "btn btn--small" : "btn"} to="/import/servers">
              <Icon name="upload" size={embedded ? 13 : 14} />
              Import
            </Link>
          )}
          <ExportMenu disabled={!found.length} onExport={(fmt) => save(fmt, found)} />
          {editable && (
            <Link className={embedded ? "btn btn--primary btn--small" : "btn btn--primary"} to={addServerUrl}>
              <Icon name="plus" size={embedded ? 13 : 14} />
              {t("Thêm server", "Add server")}
            </Link>
          )}
        </div>
      </div>

      <div className={embedded ? "profile-card__body flex flex-col gap-3" : "flex min-h-0 flex-1 flex-col gap-3"}>
        {/* Compact KPI & Resource Snapshot Bar */}
        {servers.data && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`btn btn--small ${!filters.status && !filters.issue ? "!border-accent !bg-accent-soft !text-accent" : ""}`}
              onClick={resetToAll}
            >
              <span>{t("Tất cả", "All")}</span>
              <span className="mono font-semibold tabular-nums">{liveInScope.length}</span>
            </button>
            <button
              type="button"
              className={`btn btn--small ${filters.status === "active" ? "!border-accent !bg-accent-soft !text-accent" : ""}`}
              onClick={() => set("status", filters.status === "active" ? "" : "active")}
            >
              <span className="h-2 w-2 rounded-full bg-ok" />
              <span>{statuses.active[0]}</span>
              <span className="mono font-semibold tabular-nums">{activeCount}</span>
            </button>
            {maintCount > 0 && (
              <button
                type="button"
                className={`btn btn--small ${filters.status === "maintenance" ? "!border-accent !bg-accent-soft !text-accent" : ""}`}
                onClick={() => set("status", filters.status === "maintenance" ? "" : "maintenance")}
              >
                <span className="h-2 w-2 rounded-full bg-warn" />
                <span>{statuses.maintenance[0]}</span>
                <span className="mono font-semibold tabular-nums">{maintCount}</span>
              </button>
            )}
            {issueCount > 0 && (
              <button
                type="button"
                className={`btn btn--small ${filters.issue ? "!border-accent !bg-accent-soft !text-accent" : ""}`}
                onClick={() => set("issue", filters.issue ? "" : "1")}
              >
                <Icon name="warning" size={12} className="text-warn" />
                <span>{t("Cần xử lý", "Attention")}</span>
                <span className="mono font-semibold tabular-nums">{issueCount}</span>
              </button>
            )}
            <div className="flex-1" />
            <div className="hide-mobile flex items-center gap-3 text-[12px] text-muted">
              <span className="mono tabular-nums">{number(totalCpu)} vCPU</span>
              <span>·</span>
              <span className="mono tabular-nums">{number(totalRam)} GB RAM</span>
              <span>·</span>
              <span className="mono tabular-nums">{formatStorage(totalDisk)}</span>
              <span>·</span>
              <span className="mono tabular-nums" title={t("Tổng băng thông", "Total bandwidth")}>{formatBandwidthMbps(totalBandwidthMbps)}</span>
            </div>
          </div>
        )}
        {chosen.length === 0 ? (
          <div className="cluster relative">
            <input
              className="input !w-[200px]"
              type="search"
              aria-label={t("Lọc trong bảng", "Filter table")}
              placeholder={t("Tên, IP, VMID, dịch vụ", "Name, IP, VMID, service")}
              value={filters.q}
              onChange={(event) => set("q", event.target.value)}
            />
            <Select label={t("Mọi môi trường", "All environments")} value={filters.env} onChange={(value) => set("env", value)} options={Object.entries(ENVIRONMENTS)} />
            <Select
              label={t("Mọi trạng thái", "All statuses")}
              value={filters.status}
              onChange={(value) => set("status", value)}
              options={Object.entries(statuses).map(([key, [name]]) => [key, name])}
            />
            <Select label={t("Mọi owner", "All owners")} value={filters.owner} onChange={(value) => set("owner", value)} options={owners} />
            <Button active={!!filters.issue} onClick={() => set("issue", filters.issue ? "" : "1")}>
              {t("Cần xử lý", "Needs attention")}
            </Button>
            {filtered && (
              <button type="button" className="link" onClick={clearFilters}>
                {t("Xóa bộ lọc", "Clear filters")}
              </button>
            )}
            <div className="flex-1" />
            {embedded ? (
              <div className="flex items-center gap-1.5">
                {editable && (
                  <Button small onClick={() => setManageGroupsOpen(true)}>
                    <Icon name="layers" size={13} />
                    {t("Quản lý nhóm", "Manage groups")}
                    {projectGroups.length > 0 && <span className="proj-count-pill !h-[17px] !min-w-[17px] !px-1 !text-[10.5px]">{projectGroups.length}</span>}
                  </Button>
                )}
                <Button small active={groupByRole} onClick={() => setGroupByRole((v) => !v)}>
                  <Icon name="cluster" size={13} />
                  {projectGroups.length > 0 ? t("Theo nhóm", "Grouped") : t("Nhóm theo loại", "Group by role")}
                </Button>
              </div>
            ) : (
              !scope && (
                <Button active={group} onClick={() => setGrouped(group ? "" : "1")}>
                  {t("Nhóm theo dự án", "Group by project")}
                </Button>
              )
            )}
            {(!embedded || !groupByRole) && (
              <div className="relative hide-mobile">
                <IconButton
                  label={t("Hiển thị cột", "Visible columns")}
                  aria-expanded={columnsOpen}
                  onClick={() => setColumnsOpen(!columnsOpen)}
                >
                  <Icon name="sliders" size={15} />
                </IconButton>
                <Popover label={t("Cột hiển thị", "Visible columns")} open={columnsOpen} onClose={() => setColumnsOpen(false)} className="top-[calc(100%+6px)] right-0 w-[196px]">
                  <div className="popover-head">{t("Hiển thị cột", "Visible columns")}</div>
                  {visibleColumns.map(([key, vi, en]) => {
                    const off = hidden.split(" ").includes(key);
                    return (
                      <label key={key} className="list-item">
                        <input
                          type="checkbox"
                          className="checkbox"
                          checked={!off}
                          onChange={() =>
                            setHidden((off ? hidden.split(" ").filter((item) => item !== key) : [...hidden.split(" "), key]).join(" ").trim())
                          }
                        />
                        <span>{t(vi, en)}</span>
                      </label>
                    );
                  })}
                </Popover>
              </div>
            )}
          </div>
        ) : (
          <div className="cluster swap">
            <b className="mr-2">{t(`Đã chọn ${chosen.length} server`, `${chosen.length} selected`)}</b>
            <Button onClick={() => setBulk("owner_id")}>{t("Gán owner", "Assign owner")}</Button>
            <Button onClick={() => setBulk("bo_id")}>{t("Gán BO", "Assign BO")}</Button>
            <Button onClick={() => setBulk("status")}>{t("Đổi trạng thái", "Change status")}</Button>
            <ActionButton action={() => save("xlsx", chosen)}>{t("Xuất dòng đã chọn", "Export selected")}</ActionButton>
            <Button variant="quiet" onClick={() => setChecked(new Set())}>
              {t("Bỏ chọn", "Deselect")}
            </Button>
          </div>
        )}
        <Loaded query={servers}>
          {() =>
            found.length || (embedded && groupByRole && groupedByRole.length > 0) ? (
              embedded && groupByRole ? (() => {
                const showGroupCol = editable && projectGroups.length > 0;
                const colSpan = showGroupCol ? 7 : 6;
                return (
                  <div className="overflow-x-auto">
                    <table className="table min-w-[680px]">
                      <thead>
                        <tr>
                          <th className={showGroupCol ? "w-[24%]" : "w-[28%]"}>{t("Tên", "Name")}</th>
                          <th className={showGroupCol ? "w-[17%]" : "w-[20%]"}>IP / VIP</th>
                          <th className="hide-mobile w-[14%]">{t("Cấu hình", "Specs")}</th>
                          <SortTh col="bandwidth" sort={sort} onSort={toggleSort} className="hide-mobile w-[11%]">{t("Băng thông", "Bandwidth")}</SortTh>
                          <th className="hide-mobile w-[11%]">{t("Môi trường", "Environment")}</th>
                          {showGroupCol && <th className="hide-mobile w-[14%]">{t("Nhóm", "Group")}</th>}
                          <th className="w-[11%]">{t("Trạng thái", "Status")}</th>
                        </tr>
                      </thead>
                      {groupedByRole.map((bucket) => {
                        const collapsed = collapsedRoles.has(bucket.key);
                        const list = bucket.servers;
                        return (
                          <tbody key={bucket.key}>
                            <tr
                              role="button"
                              tabIndex={0}
                              aria-expanded={!collapsed}
                              onClick={() => toggleRole(bucket.key)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleRole(bucket.key);
                                }
                              }}
                              className="cursor-pointer select-none bg-subtle transition-colors hover:bg-hover"
                            >
                              <td colSpan={colSpan} className="!h-auto !py-2 !px-3">
                                <div className="flex items-center gap-2">
                                  <Icon name="right" size={12} className={`flex-none text-muted transition-transform ${collapsed ? "" : "rotate-90 text-text"}`} />
                                  <Icon name={bucket.icon} size={13} className="flex-none text-accent" />
                                  <span className="font-semibold text-[12.5px] text-text">{bucket.name}</span>
                                  <span className="text-[12px] font-medium text-muted tabular-nums">{list.length}</span>
                                  {bucket.note && <span className="truncate text-[12px] text-muted">— {bucket.note}</span>}
                                  {!bucket.custom && projectGroups.length > 0 && (
                                    <span className="ml-auto text-[11px] text-muted">{t("Theo Role", "By Role")}</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {!collapsed &&
                              (list.length > 0 ? (
                                list.map((server) => {
                                  const specParts = [
                                    server.cpu ? `${server.cpu}C` : "",
                                    server.ram_gb ? `${server.ram_gb}G` : "",
                                    server.disk_gb ? formatStorage(server.disk_gb).replace(" ", "") : "",
                                  ].filter(Boolean);
                                  return (
                                    <tr
                                      key={server.id}
                                      className={`cursor-pointer select-none bg-surface ${server.id === selected ? "is-selected" : ""}`}
                                      onClick={() => setSelected(server.id === selected ? "" : server.id)}
                                      onDoubleClick={() => navigate(`/servers/${server.id}`)}
                                    >
                                      <th>
                                        <span className="flex w-full items-center gap-2 pr-2 font-medium">
                                          <Icon name={serverRoleIcon(server.role)} size={14} className="flex-none text-muted" />
                                          <span className="min-w-0 truncate">{server.name}</span>
                                          {troubled.has(server.id) && (
                                            <span className="h-1.5 w-1.5 flex-none rounded-full bg-warn" title={t("Cần xử lý", "Needs attention")} />
                                          )}
                                          {bucket.name === "Kubernetes" && (
                                            <span className="tag ml-auto flex-none !text-[10.5px] font-normal">
                                              {server.role.replace(K8S_ROLE, "").trim() || server.role}
                                            </span>
                                          )}
                                        </span>
                                      </th>
                                      <td className="mono">
                                        <div className="flex items-center gap-1.5">
                                          <span>{server.primary_ip || "—"}</span>
                                          {server.vip_ip && (
                                            <span className="tag !px-1.5 !text-[10px]" title={`VIP: ${server.vip_ip}`}>
                                              VIP
                                            </span>
                                          )}
                                          {server.elastic_ip && (
                                            <span className="tag !px-1.5 !text-[10px]" title={`Elastic IP: ${server.elastic_ip}`}>
                                              EIP
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="hide-mobile mono text-[12px] text-muted">
                                        {specParts.length ? specParts.join(" · ") : "—"}
                                      </td>
                                      <td className="hide-mobile text-muted" title={serverBandwidthLabel(server)}>{serverBandwidthLabel(server) || "—"}</td>
                                      <td className="hide-mobile">
                                        <span className="tag">{ENVIRONMENTS[server.environment]}</span>
                                      </td>
                                      {showGroupCol && (
                                        <td className="hide-mobile" onClick={(e) => e.stopPropagation()}>
                                          <Dropdown
                                            compact
                                            aria-label={t("Đổi nhóm server", "Change server group")}
                                            value={server.server_group_id ?? ""}
                                            options={[
                                              { value: "", label: t("Theo Role", "Auto (Role)") },
                                              ...projectGroups.map((g) => ({ value: g.id, label: g.name })),
                                            ]}
                                            onChange={(next) => void assignServerGroup(server.id, next)}
                                          />
                                        </td>
                                      )}
                                      <td>
                                        <ServerStatusLabel server={server} />
                                      </td>
                                    </tr>
                                  );
                                })
                              ) : (
                                <tr>
                                  <td colSpan={colSpan} className="!h-auto !py-2.5 text-[12.5px] text-muted">
                                    {t("Chưa có server nào trong nhóm này. Chọn nhóm trực tiếp ở cột Nhóm của server bất kỳ.", "No servers in this group yet. Assign any server using its Group dropdown.")}
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        );
                      })}
                    </table>
                  </div>
                );
              })() : (
              <div className={embedded ? "overflow-x-auto" : "table-scroll scroll-hover"}>
                <table
                  className={`table server-table ${current ? "is-compact" : ""} ${effectiveHidden
                    .split(" ")
                    .map((key) => key && `hide-${key}`)
                    .join(" ")}`}
                >
                  <thead>
                    <tr>
                      <th className="w-[34px] !pr-0 !text-clip">
                        {selectable.length > 0 && (
                          <input
                            type="checkbox"
                            className="checkbox"
                            aria-label={t("Chọn tất cả kết quả", "Select all results")}
                            checked={chosen.length === selectable.length}
                            onChange={() => setChecked(new Set(chosen.length === selectable.length ? [] : selectable.map((server) => server.id)))}
                          />
                        )}
                      </th>
                      <SortTh col="name" sort={sort} onSort={toggleSort} className="w-[16%]">{t("Tên", "Name")}</SortTh>
                      <SortTh col="ip" sort={sort} onSort={toggleSort} className="w-[13%]">IP / VIP</SortTh>
                      <th className="col-specs w-[12%]">{t("Cấu hình", "Specs")}</th>
                      <SortTh col="bandwidth" sort={sort} onSort={toggleSort} className="col-specs w-[11%]">{t("Băng thông", "Bandwidth")}</SortTh>
                      <SortTh col="vmid" sort={sort} onSort={toggleSort} className="col-vmid w-[7%]">VMID</SortTh>
                      <SortTh col="project" sort={sort} onSort={toggleSort} className="col-proj w-[10%]">{t("Dự án", "Project")}</SortTh>
                      <SortTh col="role" sort={sort} onSort={toggleSort} className="col-func w-[8%]">{t("Chức năng", "Role")}</SortTh>
                      <th className="col-services w-[16%]">{t("Dịch vụ", "Services")}</th>
                      <SortTh col="env" sort={sort} onSort={toggleSort} className="col-env w-[8%]">{t("Môi trường", "Env")}</SortTh>
                      <SortTh col="owner" sort={sort} onSort={toggleSort} className="col-own w-[9%]">Owner</SortTh>
                      <SortTh col="bo" sort={sort} onSort={toggleSort} className="col-bo w-[9%]">BO</SortTh>
                      <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Trạng thái", "Status")}</SortTh>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((server, index) => {
                      const groupCount = group && rows[index - 1]?.project_id !== server.project_id
                        ? found.filter((item) => item.project_id === server.project_id).length
                        : 0;
                      const specParts = [
                        server.cpu ? `${server.cpu}C` : "",
                        server.ram_gb ? `${server.ram_gb}G` : "",
                        server.disk_gb ? formatStorage(server.disk_gb).replace(" ", "") : "",
                      ].filter(Boolean);
                      return [
                        groupCount > 0 && (
                          <tr key={`${server.project_id}g`} className="group-row">
                            <td />
                            <th colSpan={12}>
                              <span className="group-name">
                                <b>{server.project_name}</b>{" "}
                                <span className="text-muted">
                                  {t(`${groupCount} server`, `${groupCount} ${groupCount === 1 ? "server" : "servers"}`)}
                                </span>
                              </span>
                            </th>
                          </tr>
                        ),
                        <tr
                          key={server.id}
                          className={server.id === selected ? "is-selected" : ""}
                          onClick={() => setSelected(server.id === selected ? "" : server.id)}
                          onDoubleClick={() => navigate(`/servers/${server.id}`)}
                        >
                          <td className="!pr-0 !text-clip">
                            {canEditServers(server.project_id) && (
                              <input
                                type="checkbox"
                                className="checkbox"
                                aria-label={t(`Chọn ${server.name}`, `Select ${server.name}`)}
                                checked={checked.has(server.id)}
                                onClick={(event) => event.stopPropagation()}
                                onChange={() => toggle(server.id)}
                              />
                            )}
                          </td>
                          <th title={server.name}>
                            <button type="button" className="row-name inline-flex items-center gap-2">
                              <Icon name={serverRoleIcon(server.role)} size={14} className="flex-none text-muted" />
                              <span className="truncate">{server.name}</span>
                              {troubled.has(server.id) && (
                                <span className="h-1.5 w-1.5 flex-none rounded-full bg-warn" title={t("Cần xử lý", "Needs attention")} />
                              )}
                            </button>
                          </th>
                          <td className="mono" title={server.ips}>
                            <div className="flex items-center gap-1.5">
                              <span>{server.primary_ip || "—"}</span>
                              {server.vip_ip && (
                                <span className="tag !px-1.5 !text-[10px]" title={`VIP: ${server.vip_ip}`}>
                                  VIP
                                </span>
                              )}
                              {server.elastic_ip && (
                                <span className="tag !px-1.5 !text-[10px]" title={`Elastic IP: ${server.elastic_ip}`}>
                                  EIP
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="col-specs mono text-[12px] text-muted" title={server.os}>
                            {specParts.length ? specParts.join(" · ") : "—"}
                          </td>
                          <td className="col-specs mono text-[12px] text-muted" title={serverBandwidthLabel(server)}>{serverBandwidthLabel(server) || "—"}</td>
                          <td className="mono col-vmid">{server.vmid}</td>
                          <td className="col-proj" title={server.project_name}>
                            {server.project_name}
                          </td>
                          <td className="col-func">{server.role}</td>
                          <td className="col-services">
                            {server.services ? <ServiceTags value={server.services} limit={3} /> : "—"}
                          </td>
                          <td className="col-env">
                            <span className="tag">{ENVIRONMENTS[server.environment]}</span>
                          </td>
                          <td className="col-own">
                            <ProfileHover contactId={server.owner_id} projectId={server.project_id} name={server.owner} />
                          </td>
                          <td className="col-bo">
                            <ProfileHover contactId={server.bo_id} projectId={server.project_id} name={server.bo} />
                          </td>
                          <td>
                            <ServerStatusLabel server={server} />
                          </td>
                        </tr>,
                      ];
                    })}
                  </tbody>
                </table>
              </div>
              )
            ) : filtered ? (
              <Empty title={t("Không có server nào khớp", "No matching servers")}>
                <Button onClick={clearFilters}>{t("Xóa bộ lọc", "Clear filters")}</Button>
              </Empty>
            ) : (
              <Empty title={scope ? t("Dự án này chưa có server", "No servers in this project yet") : t("Chưa có server nào", "No servers yet")}>
                {editable && (
                  <>
                    <span>{t("Thêm từng server, hoặc nhập cả danh sách từ file CSV.", "Add servers one by one, or import a list from a CSV file.")}</span>
                    <div className="cluster justify-center">
                      <Link className="btn btn--primary" to={addServerUrl}>
                        {t("Thêm server", "Add server")}
                      </Link>
                      <Link className="btn" to="/import/servers">
                        {t("Nhập CSV", "Import CSV")}
                      </Link>
                    </div>
                  </>
                )}
              </Empty>
            )
          }
        </Loaded>
        {found.length > 0 && (!embedded || !groupByRole) && (
          <Pagination
            page={paged.page}
            pages={paged.pages}
            pageSize={paged.pageSize}
            total={paged.total}
            start={paged.start}
            end={paged.end}
            onPage={paged.setPage}
            onPageSize={paged.setPageSize}
            unit="server"
          />
        )}
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="flex min-w-0 items-start gap-3">
        {content}
        {current && (
          <ServerPanel
            key={current.id}
            server={current}
            issues={(issues.data ?? []).filter((issue) => issue.id === current.id)}
            onClose={() => setSelected("")}
          />
        )}
        {bulk && (
          <BulkDialog
            field={bulk}
            ids={chosen.map((server) => server.id)}
            onClose={() => setBulk(null)}
            onDone={() => {
              setBulk(null);
              setChecked(new Set());
            }}
          />
        )}
        {manageGroupsOpen && projectId && (
          <ServerGroupsDialog
            projectId={projectId}
            groups={projectGroups}
            onClose={() => setManageGroupsOpen(false)}
            onChanged={async () => {
              await queryClient.invalidateQueries({ queryKey: ["project-server-groups", projectId] });
              await refresh();
            }}
          />
        )}
      </div>
    );
  }

  return (
    <>
      {content}
      {current && (
        <ServerPanel
          key={current.id}
          server={current}
          issues={(issues.data ?? []).filter((issue) => issue.id === current.id)}
          onClose={() => setSelected("")}
        />
      )}
      {bulk && (
        <BulkDialog
          field={bulk}
          ids={chosen.map((server) => server.id)}
          onClose={() => setBulk(null)}
          onDone={() => {
            setBulk(null);
            setChecked(new Set());
          }}
        />
      )}
    </>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
}) {
  return (
    <Dropdown
      className="!w-auto min-w-[132px] max-w-[196px]"
      aria-label={label}
      value={value}
      options={[{ value: "", label }, ...options.map(([key, name]) => ({ value: key, label: name }))]}
      onChange={onChange}
    />
  );
}

function BulkDialog({
  field,
  ids,
  onClose,
  onDone,
}: {
  field: "owner_id" | "bo_id" | "status";
  ids: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { lang, t } = useI18n();
  const statuses = serverStatuses(lang);
  const contacts = useContacts();
  const refresh = useRefresh();
  const [contact, setContact] = useState("");
  const title = {
    owner_id: t("Gán owner", "Assign owner"),
    bo_id: t("Gán BO", "Assign BO"),
    status: t("Đổi trạng thái", "Change status"),
  }[field];
  return (
    <Dialog
      title={t(`${title} cho ${ids.length} server`, `${title} for ${ids.length} ${ids.length === 1 ? "server" : "servers"}`)}
      onClose={onClose}
    >
      <Form
        submit={t("Áp dụng", "Apply")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const change: BulkChange = { ids, [field]: field === "status" ? values.status : contact };
          await api("POST", "/servers/bulk", change);
          await refresh();
          toast(t(`Đã cập nhật ${ids.length} server`, `Updated ${ids.length} ${ids.length === 1 ? "server" : "servers"}`));
          onDone();
        }}
      >
        {field === "status" ? (
          <SelectField
            label={t("Trạng thái", "Status")}
            name="status"
            hint={t("Server đã dừng vẫn giữ IP cho tới khi bạn thu hồi.", "Retired servers keep their IPs until you release them.")}
          >
            {Object.entries(statuses).map(([key, [name]]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </SelectField>
        ) : (
          <Picker
            label={field === "owner_id" ? "Owner" : "BO"}
            name={field}
            required
            value={contact}
            onChange={setContact}
            options={(contacts.data ?? []).filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, detail: item.email }))}
          />
        )}
      </Form>
    </Dialog>
  );
}

const GROUP_ICON_OPTIONS: { id: IconName; label: string }[] = [
  { id: "server", label: "Server" },
  { id: "cluster", label: "Cluster / K8s" },
  { id: "database", label: "Database" },
  { id: "firewall", label: "Firewall" },
  { id: "balance", label: "Load Balancer" },
  { id: "monitor", label: "Monitoring" },
  { id: "shield", label: "Security" },
  { id: "cpu", label: "GPU / Compute" },
  { id: "cache", label: "Cache" },
  { id: "queue", label: "Queue" },
  { id: "storage", label: "Storage" },
  { id: "cloud", label: "Cloud" },
  { id: "terminal", label: "Automation / App" },
  { id: "layers", label: "General" },
];

function ServerGroupsDialog({
  projectId,
  groups,
  onClose,
  onChanged,
}: {
  projectId: string;
  groups: ProjectServerGroup[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<ProjectServerGroup | null>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<IconName>("cluster");
  const [note, setNote] = useState("");
  const [sortOrder, setSortOrder] = useState(0);
  const [busy, setBusy] = useState(false);

  const startNew = () => {
    setEditing(null);
    setName("");
    setIcon("cluster");
    setNote("");
    setSortOrder(groups.length);
  };

  const startEdit = (g: ProjectServerGroup) => {
    setEditing(g);
    setName(g.name);
    setIcon((g.icon as IconName) || "server");
    setNote(g.note);
    setSortOrder(g.sort_order);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const body: ServerGroupInput = { name: name.trim(), icon, note: note.trim(), sort_order: Number(sortOrder) || 0 };
      if (editing) {
        await api("PATCH", `/server-groups/${editing.id}`, body);
        toast(t(`Đã cập nhật nhóm ${body.name}`, `Updated group ${body.name}`));
      } else {
        await api("POST", `/projects/${projectId}/server-groups`, body);
        toast(t(`Đã tạo nhóm ${body.name}`, `Created group ${body.name}`));
      }
      await onChanged();
      startNew();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={t("Quản lý nhóm server của dự án", "Manage project server groups")} wide onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-[12.5px] text-muted">
          {t(
            "Tạo nhóm riêng cho dự án (vd: K8s Prod, Core DB, HAProxy Edge). Server chưa gán nhóm sẽ tự động gom theo Role.",
            "Create custom groups for this project (e.g. K8s Prod, Core DB, HAProxy Edge). Unassigned servers automatically fall back to Role grouping.",
          )}
        </p>

        {/* Add / Edit form */}
        <form onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-border bg-subtle p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold">
              {editing ? t(`Đang sửa: ${editing.name}`, `Editing: ${editing.name}`) : t("Tạo nhóm mới", "Create new group")}
            </span>
            {editing && (
              <Button small variant="quiet" onClick={startNew}>
                {t("Hủy sửa", "Cancel edit")}
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1.2fr_1fr_90px]">
            <input
              className="input"
              required
              maxLength={100}
              placeholder={t("Tên nhóm (vd: Core DB, K8s Prod…)", "Group name (e.g. Core DB, K8s Prod…)")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="input"
              maxLength={500}
              placeholder={t("Mô tả ngắn (tuỳ chọn)", "Short note (optional)")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <input
              className="input mono"
              type="number"
              aria-label={t("Thứ tự", "Order")}
              title={t("Thứ tự hiển thị (nhỏ xếp trước)", "Display order (smaller first)")}
              value={sortOrder}
              onChange={(e) => setSortOrder(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {GROUP_ICON_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.label}
                  onClick={() => setIcon(opt.id)}
                  className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border transition-colors ${
                    icon === opt.id
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-border bg-surface text-muted hover:border-border-strong hover:text-text"
                  }`}
                >
                  <Icon name={opt.id} size={14} />
                </button>
              ))}
            </div>
            <Button type="submit" small variant="primary" disabled={busy || !name.trim()}>
              <Icon name={editing ? "save" : "plus"} size={13} />
              {editing ? t("Lưu nhóm", "Save group") : t("Thêm nhóm", "Add group")}
            </Button>
          </div>
        </form>

        {/* Existing custom groups list */}
        {groups.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {groups.map((g) => (
              <div key={g.id} className="flex items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2">
                <span className="flex h-7 w-7 flex-none items-center justify-center rounded-md border border-border bg-subtle text-accent">
                  <Icon name={(g.icon as IconName) || "server"} size={14} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-[13px]">{g.name}</div>
                  {g.note && <div className="truncate text-[11.5px] text-muted">{g.note}</div>}
                </div>
                <span className="mono text-[11.5px] text-muted">#{g.sort_order}</span>
                <Button small variant="quiet" onClick={() => startEdit(g)} title={t("Sửa", "Edit")}>
                  <Icon name="edit" size={13} />
                </Button>
                <ActionButton
                  small
                  variant="quiet"
                  ask={t(`Xóa nhóm "${g.name}"? Các server trong nhóm sẽ tự quay về gom theo Role.`, `Delete group "${g.name}"? Servers in it will fall back to Role grouping.`)}
                  action={async () => {
                    await api("DELETE", `/server-groups/${g.id}`);
                    await onChanged();
                    if (editing?.id === g.id) startNew();
                    toast(t(`Đã xóa nhóm ${g.name}`, `Deleted group ${g.name}`));
                  }}
                >
                  <Icon name="trash" size={13} />
                </ActionButton>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-2 text-center text-[12.5px] text-muted">
            {t("Chưa có nhóm tùy chỉnh nào cho dự án này.", "No custom groups defined for this project yet.")}
          </p>
        )}
      </div>
    </Dialog>
  );
}

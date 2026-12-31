import { personDetail } from "../lib/people";
import { daysUntil } from "../lib/worklist";
import { expiryIcon, healthIcon } from "../lib/monitor";
import { AccountDelivery } from "../components/AccountMail";
import { ProfileHover } from "../components/ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useDomains, useFirewall, useIssues, usePrefixes, useProjects, useRefresh, useServers, useVulnerabilities } from "../api/queries";
import type { AccountWithPassword, DomainRow, Environment, MapSummary, MapView, Person, ProjectDocRow, ProjectMember, ProjectPeering, ProjectRole, ProjectSecurityGroup, ProjectVpc, ProjectWikiHubBinding, ServerRow } from "../api/types";
import { CompletenessCard } from "../components/Completeness";
import { Icon, type IconName } from "../components/Icon";
import { MapPreview } from "../components/MapPreview";
import { ProjectCloudNetwork } from "../components/ProjectCloudNetwork";
import { ProjectDocs } from "../components/ProjectDocs";
import { countFiles, docParts, folderName, folderNames } from "../lib/docFolders";
import { ProjectIcon } from "../components/ProjectIcon";
import { ProjectLinksBar, ProjectSettings } from "../components/ProjectSettings";
import { formatStorage, serverRoleIcon } from "../components/ServerPanel";
import { isActiveVulnerability, VulnerabilityListView } from "../components/VulnerabilityListView";
import { formatBandwidthMbps, sumBandwidthMbps } from "../lib/bandwidth";
import { generateCloudMap, type ProjectDependency } from "../lib/mapGen";
import { DomainDetailPanel, DomainDialog, Domains, RecordExpiry } from "./Domains";
import { Servers } from "./Servers";
import { toast } from "../components/toast";
import {
  Breadcrumb,
  Button,
  Count,
  Dialog,
  Dropdown,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loaded,
  Panel,
  Status,
  Tabs,
  UsernameField,
} from "../components/ui";
import { Skeleton } from "../components/Skeleton";
import { useKept } from "../components/undoDelete";
import { ago, matches, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { ENVIRONMENTS, projectRoleLabels } from "../lib/labels";
import { useMe } from "../me";

const K8S_ROLE = /\b(kubernetes|k8s)\b/i;

type ProjectTab = "overview" | "servers" | "network" | "domains" | "docs" | "security" | "settings";

export function ProjectDetail() {
  const { lang, t } = useI18n();
  const projectRoles = projectRoleLabels(lang);
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { canManageProject, canEditServers, canEditMaps, canAccessDomainFiles } = useMe();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const projects = useProjects();
  const servers = useServers();
  const domains = useDomains();
  const issues = useIssues(params.get("tab") !== "domains", id);
  const vulnerabilities = useVulnerabilities({ project_id: id });
  const openCount = vulnerabilities.data?.filter(isActiveVulnerability).length;
  const maps = useQuery({ queryKey: ["maps", id], queryFn: () => api<MapSummary[]>("GET", `/projects/${id}/maps`) });
  const members = useQuery({ queryKey: ["members", id], queryFn: () => api<ProjectMember[]>("GET", `/projects/${id}/members`) });
  const projectDocs = useKept(useQuery({ queryKey: ["project-docs", id], queryFn: () => api<ProjectDocRow[]>("GET", `/projects/${id}/docs`) }));
  const wikiHubBinding = useQuery({ queryKey: ["project-wikihub", id], queryFn: () => api<ProjectWikiHubBinding>("GET", `/projects/${id}/wikihub`) });
  const [dialog, setDialog] = useState<"members" | "map" | null>(null);
  const [domainEdit, setDomainEdit] = useState<DomainRow | null | "new">(null);
  // In the address, so a missing expiry date or an expired domain elsewhere can link to its record.
  const selectedDomainId = params.get("domain");
  const setSelectedDomainId = (domain: string | null) => {
    const next = new URLSearchParams(params);
    if (domain) next.set("domain", domain);
    else next.delete("domain");
    setParams(next, { replace: true });
  };
  const mapsSection = useRef<HTMLElement>(null);
  const close = () => setDialog(null);
  const project = projects.data?.find((item) => item.id === id);

  const editable = canManageProject(id);
  const canServers = canEditServers(id);
  const canMaps = canEditMaps(id);
  const tabParam = params.get("tab");
  const activeTab: ProjectTab =
    tabParam === "servers" || tabParam === "network" || tabParam === "domains" || tabParam === "docs" || tabParam === "security" || (editable && tabParam === "settings")
      ? tabParam
      : "overview";
  const securityLabel = t("Bảo mật / Lỗ hổng", "Security / Vulns");
  const docsLabel = t("Tài liệu vận hành", "Ops Docs");
  /** Keeps the filters of the tables inside the tabs; what belonged to one tab, such as an open record, is dropped. */
  const open = (own: Record<string, string>) =>
    setParams([...[...params].filter(([key]) => /^(servers|domains)\./.test(key)), ...Object.entries(own)], { replace: true });
  const setTab = (next: ProjectTab) => open(next === "overview" ? {} : { tab: next });
  const mine = (servers.data ?? []).filter((server) => server.project_id === id && server.status !== "retired");
  const runningCount = mine.filter((server) => server.status === "active").length;
  const totalCpu = useMemo(() => mine.reduce((sum, s) => sum + (s.cpu ?? 0), 0), [mine]);
  const totalRam = useMemo(() => mine.reduce((sum, s) => sum + (s.ram_gb ?? 0), 0), [mine]);
  const totalBandwidthMbps = sumBandwidthMbps(mine);
  const totalDisk = useMemo(() => mine.reduce((sum, s) => sum + (s.disk_gb ?? 0), 0), [mine]);
  const envCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of mine) counts[s.environment] = (counts[s.environment] ?? 0) + 1;
    return Object.entries(counts);
  }, [mine]);
  const groupedServers = useMemo(() => {
    const map = new Map<string, { icon: IconName; servers: ServerRow[]; cpu: number; ram: number }>();
    for (const s of mine) {
      const key = s.server_group_name?.trim() || (K8S_ROLE.test(s.role ?? "") ? "Kubernetes" : s.role || t("Khác", "Other"));
      const icon = (s.server_group_icon as IconName | null) || serverRoleIcon(key);
      const entry = map.get(key);
      if (entry) {
        entry.servers.push(s);
        entry.cpu += s.cpu ?? 0;
        entry.ram += s.ram_gb ?? 0;
      } else {
        map.set(key, { icon, servers: [s], cpu: s.cpu ?? 0, ram: s.ram_gb ?? 0 });
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], "vi"));
  }, [mine, t]);
  if (!project) {
    return (
      <Panel>
        {projects.isPending ? (
          <Skeleton shape="detail" />
        ) : (
          <Empty title={t("Không tìm thấy dự án", "Project not found")}>
            {t("Dự án này không tồn tại, hoặc bạn không có quyền xem.", "This project doesn't exist, or you don't have access to it.")}
          </Empty>
        )}
      </Panel>
    );
  }
  const attention = issues.data ?? [];
  const broken = new Set(attention.map((issue) => issue.id));
  const expired = attention.some((issue) => issue.issue === "cert_expiring" && (daysUntil(issue.detail) ?? 0) < 0);
  const down = attention.find((issue) => issue.issue === "domain_down");
  const projectDomains = (domains.data ?? []).filter((d) => d.project_id === id);
  const selectedDomain = projectDomains.find((d) => d.id === selectedDomainId) ?? null;
  const mapList = maps.data ?? [];
  const memberList = members.data ?? [];
  const [storage, storageUnit] = totalDisk > 0 ? formatStorage(totalDisk).split(" ") : ["0", "GB"];
  const [bandwidth, bandwidthUnit] = formatBandwidthMbps(totalBandwidthMbps).split(" ");
  const initials = (name: string) =>
    name
      .trim()
      .split(/\s+/)
      .slice(-2)
      .map((w) => w[0] ?? "")
      .join("")
      .toUpperCase() || "?";

  return (
    <div className="proj-shell proj-shell--detail">
      <Breadcrumb
        items={[
          { label: t("Dự án", "Projects"), to: "/projects" },
          { label: project.name, to: activeTab !== "overview" ? `/projects/${id}` : undefined },
          ...(activeTab === "servers" ? [{ label: "Servers" }] : []),
          ...(activeTab === "network" ? [{ label: t("Mạng & Cloud", "Cloud & Network") }] : []),
          ...(activeTab === "domains" ? [{ label: t("Tên miền & SSL", "Domains & SSL") }] : []),
          ...(activeTab === "docs" ? [{ label: docsLabel }] : []),
          ...(activeTab === "security" ? [{ label: securityLabel }] : []),
          ...(activeTab === "settings" ? [{ label: t("Cài đặt", "Settings") }] : []),
        ]}
      />

      {/* Unified Project Header Card */}
      <header className="proj-head-card">
        <div className="proj-head-card__top">
          <ProjectIcon project={project} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="!text-[20px] !leading-7 !whitespace-normal">{project.name}</h1>
              <span className="proj-code-badge">{project.code}</span>
              {project.category && <span className="tag">{project.category}</span>}
              {project.archived && <Status tone="off">{t("Đã lưu trữ", "Archived")}</Status>}
            </div>
            {project.summary ? (
              <p className="mt-1 text-[13.5px] text-muted">{project.summary}</p>
            ) : (
              editable && (
                <button
                  type="button"
                  className="mt-1 text-[12.5px] text-muted hover:text-text"
                  onClick={() => setTab("settings")}
                >
                  {t("+ Thêm tóm tắt ngắn cho dự án…", "+ Add a short project summary…")}
                </button>
              )
            )}
            {(project.links?.length ?? 0) > 0 && (
              <div className="mt-3">
                <ProjectLinksBar links={project.links ?? []} />
              </div>
            )}
          </div>
          {activeTab === "overview" && (
            <div className="flex flex-wrap items-center gap-2">
              {canServers && !project.archived && (
                <Link className="btn btn--primary" to={`/servers/new?project=${id}`}>
                  <Icon name="plus" size={14} />
                  {t("Thêm server", "Add server")}
                </Link>
              )}
            </div>
          )}
        </div>

        <div className="proj-head-card__tabs">
          <Tabs<ProjectTab>
            label={t("Mục dự án", "Project sections")}
            value={activeTab}
            onChange={setTab}
            items={[
              ["overview", t("Tổng quan", "Overview")],
              ["servers", t("Server", "Servers"), servers.data && mine.length],
              ["network", t("Mạng & Cloud", "Cloud & Network")],
              ["domains", t("Tên miền & SSL", "Domains & SSL"), domains.data && projectDomains.length],
              ["docs", docsLabel, projectDocs.data && countFiles(projectDocs.data)],
              ["security", securityLabel, openCount],
              ...(editable ? ([["settings", t("Cài đặt", "Settings")]] as ["settings", string][]) : []),
            ]}
          />
        </div>
      </header>

      {activeTab === "settings" ? (
        <ProjectSettings
          project={project}
          members={members.data}
          membersError={members.error}
          canArchive={editable}
          onManageMembers={() => setDialog("members")}
        />
      ) : activeTab === "servers" ? (
        <Servers projectId={id} />
      ) : activeTab === "domains" ? (
        <Domains projectId={project.id} />
      ) : activeTab === "docs" ? (
        <ProjectDocs project={project} />
      ) : activeTab === "security" ? (
        <VulnerabilityListView projectId={project.id} />
      ) : activeTab === "network" ? (
        <ProjectCloudNetwork project={project} editable={editable || canServers} />
      ) : (
        <div key={activeTab} className="proj-body">
          {/* 4-column Compact KPI Strip */}
          <section className="proj-stats" aria-label={t("Chỉ số dự án", "Project metrics")}>
            <button type="button" onClick={() => setTab("servers")} className="proj-stat cursor-pointer text-left">
              <div className="proj-stat__head">
                <span>{t("Server đang dùng", "Active servers")}</span>
                <span className="proj-stat__icon">
                  <Icon name="server" size={12} />
                </span>
              </div>
              <div className="proj-stat__val">
                <Count value={mine.length} />
              </div>
              <div className="proj-stat__sub flex flex-wrap items-center gap-1.5">
                <span>{t(`${runningCount} đang chạy`, `${runningCount} running`)}</span>
                {envCounts.slice(0, 2).map(([envKey, cnt]) => (
                  <span key={envKey} className="rounded bg-subtle px-1.5 py-0.5 text-[11px] font-medium capitalize text-text">
                    {envKey} {cnt}
                  </span>
                ))}
              </div>
            </button>

            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Tài nguyên tính toán", "Compute footprint")}</span>
                <span className="proj-stat__icon">
                  <Icon name="cpu" size={12} />
                </span>
              </div>
              <div className="proj-stat__metrics">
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
              </div>
            </div>

            <button type="button" onClick={() => setTab("domains")} className="proj-stat cursor-pointer text-left">
              <div className="proj-stat__head">
                <span>{t("Tên miền & SSL cần xử lý", "Domains & SSL to do")}</span>
                <span className={`proj-stat__icon ${!issues.data ? "" : down || expired ? "!text-error !bg-error/10" : broken.size ? "proj-stat__icon--warn" : "proj-stat__icon--ok"}`}>
                  <Icon name={!issues.data ? "clock" : down ? healthIcon("down", down.stopped) : expiryIcon(expired ? -1 : broken.size ? 0 : 31)} size={15} />
                </span>
              </div>
              <div className={`proj-stat__val ${!issues.data ? "" : down || expired ? "text-error" : broken.size ? "text-warn" : "text-ok"}`}>
                {issues.data ? <Count value={broken.size} /> : "—"}
              </div>
              <div className="proj-stat__sub">
                {issues.error ? t("Không tải được", "Could not load") : !issues.data ? t("Đang tải…", "Loading…") : broken.size > 0
                  ? t("Xem tên miền", "View domains")
                  : t("Tên miền & SSL đều ổn", "All domains & SSL are fine")}
              </div>
            </button>

            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Kiến trúc & Tên miền", "Maps & Domains")}</span>
                <span className="proj-stat__icon">
                  <Icon name="map" size={12} />
                </span>
              </div>
              <div className="proj-stat__metrics">
                <button
                  type="button"
                  onClick={() => {
                    mapsSection.current?.focus({ preventScroll: true });
                    mapsSection.current?.scrollIntoView({ block: "start" });
                  }}
                >
                  <span className="proj-stat__val"><Count value={mapList.length} /></span>
                  <span className="proj-stat__sub">{t("Sơ đồ", "Maps")}</span>
                </button>
                <button type="button" onClick={() => setTab("domains")}>
                  <span className="proj-stat__val"><Count value={projectDomains.length} /></span>
                  <span className="proj-stat__sub">{t("Tên miền", "Domains")}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 2-column Bento Content: Left = Profile/Ownership, Members, Domains & SSL; Right = Servers + Maps */}
          <div className="proj-grid">
            {/* Left Column: About & Ownership + Members + Domains & SSL */}
            <aside className="flex min-w-0 flex-col gap-4">
              <section className="profile-card">
                <div className="profile-card__head">
                  <h2>{t("Thông tin & Phụ trách", "About & Ownership")}</h2>
                  {editable && (
                    <Button small variant="quiet" onClick={() => setTab("settings")} title={t("Chỉnh sửa trong Cài đặt", "Edit in Settings")}>
                      <Icon name="edit" size={13} />
                    </Button>
                  )}
                </div>
                <div className="profile-card__body flex flex-col gap-3.5">
                  {project.description ? (
                    <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-text">{project.description}</p>
                  ) : (
                    <p className="text-[12.5px] text-muted">
                      {t("Chưa có mô tả chi tiết cho dự án này.", "No detailed description yet.")}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-x-4 gap-y-3 pt-1">
                    {(
                      [
                        ["Owner", project.owner, project.owner_id, project.owner_account],
                        ["PM", project.pm, project.pm_id, project.pm_account],
                        [t("BO hạ tầng", "Infra BO"), project.bo, project.bo_id, project.bo_account],
                        [t("BO ứng dụng", "App BO"), project.app_bo, project.app_bo_id, project.app_bo_account],
                        [t("Dev dự án", "Project dev"), project.project_dev, project.project_dev_id, project.project_dev_account],
                        [t("Dev triển khai", "Deployment dev"), project.deploy_dev, project.deploy_dev_id, project.deploy_dev_account],
                      ] as const
                    ).map(([label, val, contactId, account]) => (
                      <div key={label} className="min-w-0">
                        <div className="text-[11px] font-medium text-muted">{label}</div>
                        <div className="mt-0.5 truncate text-[13px] font-medium text-text"><ProfileHover contactId={contactId} projectId={project.id} name={val} account={account} /></div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              <section className="profile-card">
                <div className="profile-card__head">
                  <div className="flex items-center gap-2">
                    <h2>{t("Thành viên", "Members")}</h2>
                    <span className="proj-count-pill">{memberList.length}</span>
                  </div>
                  {editable && (
                    <Button small variant="quiet" onClick={() => setDialog("members")}>
                      {t("Quản lý", "Manage")}
                    </Button>
                  )}
                </div>
                <div className="profile-card__body">
                  <ErrorMessage error={members.error} />
                  {memberList.length > 0 ? (
                    <div className="flex flex-col gap-2">
                      {memberList.map((person) => (
                        <div key={person.id} className="flex items-center gap-2.5 rounded-md px-1 py-0.5">
                          <span className="proj-member-av" aria-hidden="true">
                            {initials(person.name)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[12.5px] font-medium"><ProfileHover userId={person.id} projectId={project.id} name={person.name} account={person.username} /></span>
                              {person.role !== "member" && <span className="tag !text-[11px]">{projectRoles[person.role][0]}</span>}
                            </div>
                            <div className="truncate text-[11px] text-muted">{person.email}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-muted">
                      {t("Chưa có thành viên nào được gán vào dự án này.", "No members assigned to this project yet.")}
                    </p>
                  )}
                </div>
              </section>

              {/* Operational Documentation & WikiHub Quick Card */}
              <section className="profile-card">
                <div className="profile-card__head">
                  <div className="flex items-center gap-2">
                    <h2>{docsLabel}</h2>
                    <span className="proj-count-pill">{countFiles(projectDocs.data ?? [])}</span>
                  </div>
                  <Button small variant="quiet" onClick={() => setTab("docs")}>
                    {t("Xem tất cả", "Open docs")}
                    <Icon name="right" size={12} />
                  </Button>
                </div>
                <div className="profile-card__body flex flex-col gap-2">
                  {wikiHubBinding.data?.configured && wikiHubBinding.data.space_key && (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-subtle/50 px-2.5 py-2 text-[12px]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon name="docs" size={13} className="flex-none text-accent" />
                        <span className="truncate font-medium">
                          {wikiHubBinding.data.site_name || "WikiHub"}: {wikiHubBinding.data.space_name || wikiHubBinding.data.space_key}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTab("docs")}
                        className="link flex-none cursor-pointer border-0 bg-transparent p-0 text-[11.5px]"
                      >
                        {t("Duyệt", "Browse")}
                      </button>
                    </div>
                  )}
                  {(projectDocs.data?.length ?? 0) > 0 ? (
                    <div className="-mx-2 flex flex-col gap-0.5">
                      {(projectDocs.data ?? []).slice(0, 5).map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => open({ tab: "docs", doc: doc.id })}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-subtle"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 truncate text-[12.5px] font-medium text-text">
                              {doc.pinned && <span className="text-accent">★</span>}
                              <span className="truncate">{folderName(docParts(doc), t)}</span>
                              {doc.restricted && <Icon name="lock" size={11} className="flex-none text-warn" />}
                            </div>
                            <div className="text-[11px] text-muted">
                              {[folderNames(docParts(doc), t).slice(0, -1).join(" / "), t(`${countFiles([doc])} tệp`, `${countFiles([doc])} files`), ago(doc.updated_at)].filter(Boolean).join(" · ")}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-muted">
                      {t("Chưa có tài liệu vận hành nội bộ nào. Bấm 'Xem tất cả' để tạo runbook hoặc liên kết WikiHub.", "No internal runbooks yet. Open docs to write one or link WikiHub.")}
                    </p>
                  )}
                </div>
              </section>

              {/* Domains, SSL & Cert Vault Card */}
              <section className="profile-card">
                <div className="profile-card__head">
                  <div className="flex items-center gap-2">
                    <h2>{t("Tên miền & SSL", "Domains & SSL")}</h2>
                    <span className="proj-count-pill">{projectDomains.length}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {projectDomains.length > 0 && (
                      <Button small variant="quiet" onClick={() => setTab("domains")}>
                        {t("Quản lý", "Manage")}
                        <Icon name="right" size={12} />
                      </Button>
                    )}
                    {(editable || canServers) && (
                      <Button small variant="quiet" onClick={() => setDomainEdit("new")}>
                        <Icon name="plus" size={13} />
                        {t("Thêm", "Add")}
                      </Button>
                    )}
                  </div>
                </div>
                <div className="profile-card__body">
                  {projectDomains.length > 0 ? (
                    <div className="-mx-2 flex flex-col gap-0.5">
                      {projectDomains.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 bg-transparent px-2 py-2 text-left transition-colors hover:bg-subtle"
                          onClick={() => setSelectedDomainId(d.id)}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="mono truncate text-[12.5px] font-medium">{d.name}</div>
                            <div className="flex items-center gap-2 pt-0.5 text-[11px] text-muted">
                              <span>{d.kind.toUpperCase()}</span>
                              {canAccessDomainFiles(project.id) && d.file_count > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-accent">
                                  <Icon name="lock" size={10} />
                                  {d.file_count} cert
                                </span>
                              )}
                            </div>
                          </div>
                          <RecordExpiry item={d} />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-muted">
                      {t("Chưa có tên miền hoặc chứng chỉ SSL nào cho dự án này.", "No domains or SSL certificates for this project yet.")}
                    </p>
                  )}
                </div>
              </section>
            </aside>

            {/* Right Column: Servers by Group/Role + Architecture Maps */}
            <div className="flex min-w-0 flex-col gap-4">
              {!project.archived && (
                <CompletenessCard
                  key={id}
                  projectId={id}
                  servers={mine}
                  domains={projectDomains}
                  defaultOpen={params.has("missing")}
                  onCreateMap={canMaps ? () => setDialog("map") : undefined}
                />
              )}

              {/* Servers by Group / Role Card */}
              <section className="profile-card">
                <div className="profile-card__head flex-wrap">
                  <div className="flex items-center gap-2">
                    <h2>{t("Phân bổ server theo nhóm", "Servers by group")}</h2>
                    <span className="proj-count-pill">{mine.length}</span>
                  </div>
                  <Button small variant="quiet" onClick={() => setTab("servers")}>
                    {t("Quản lý server", "Manage servers")}
                    <Icon name="right" size={13} />
                  </Button>
                </div>
                <div className="profile-card__body !py-1.5">
                  {groupedServers.length > 0 ? (
                    <div className="divide-y divide-border/50">
                      {groupedServers.map(([groupLabel, { icon, servers: list, cpu, ram }]) => (
                        <div key={groupLabel} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:gap-4">
                          <div className="flex min-w-0 flex-none items-center justify-between gap-2 sm:w-[195px] sm:flex-col sm:items-start sm:gap-0.5">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-text">
                              <Icon name={icon} size={13} className="flex-none text-accent" />
                              <span className="truncate">{groupLabel}</span>
                              <span className="text-[11.5px] font-normal text-muted tabular-nums">({list.length})</span>
                            </span>
                            {(cpu > 0 || ram > 0) && (
                              <span className="text-[11.5px] text-muted">
                                {cpu > 0 ? `${cpu} vCPU` : ""}
                                {cpu > 0 && ram > 0 ? " · " : ""}
                                {ram > 0 ? `${ram} GB` : ""}
                              </span>
                            )}
                          </div>
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                            {list.slice(0, 8).map((srv) => (
                              <Link
                                key={srv.id}
                                to={`/servers/${srv.id}`}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/80 bg-subtle/50 px-2 py-1 text-[12px] text-text no-underline transition-colors hover:border-accent/50 hover:bg-accent-soft/40 hover:text-accent"
                              >
                                <span
                                  className={`h-1.5 w-1.5 flex-none rounded-full ${
                                    srv.status === "active"
                                    ? "bg-ok"
                                    : "bg-[var(--color-text-muted)]"
                                  }`}
                                />
                                <span className="truncate font-medium">{srv.name}</span>
                                {srv.primary_ip && <span className="mono flex-none !text-[11px] text-muted">{srv.primary_ip}</span>}
                              </Link>
                            ))}
                            {list.length > 8 && (
                              <button
                                type="button"
                                onClick={() => setTab("servers")}
                                className="inline-flex cursor-pointer items-center rounded-md border border-dashed border-border bg-transparent px-2 py-1 text-[11.5px] font-medium text-muted transition-colors hover:border-accent hover:text-accent"
                              >
                                +{list.length - 8}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-5 text-center text-muted">
                      {t("Dự án này chưa có server nào.", "This project has no servers yet.")}
                    </div>
                  )}
                </div>
              </section>

              {/* Architecture Maps Card */}
              <section ref={mapsSection} tabIndex={-1} className="profile-card scroll-mt-1">
                <div className="profile-card__head">
                  <div className="flex items-center gap-2">
                    <h2>{t("Sơ đồ kiến trúc", "Architecture maps")}</h2>
                    <span className="proj-count-pill">{mapList.length}</span>
                  </div>
                  {canMaps && (
                    <Button small onClick={() => setDialog("map")}>
                      <Icon name="plus" size={13} />
                      {t("Tạo sơ đồ", "New map")}
                    </Button>
                  )}
                </div>
                <div className="profile-card__body">
                  <ErrorMessage error={maps.error} />
                  {(() => {
                    const singleMap = mapList.length === 1 ? mapList[0] : undefined;
                    if (singleMap) {
                      return (
                        <Link
                          to={`/projects/${id}/maps/${singleMap.id}`}
                          className="group grid grid-cols-1 overflow-hidden rounded-lg border border-border bg-subtle no-underline transition-colors hover:border-accent sm:grid-cols-[minmax(0,1.4fr)_minmax(200px,1fr)]"
                        >
                          <div className="bg-surface p-2">
                            <MapPreview id={singleMap.id} />
                          </div>
                          <div className="flex flex-col justify-between gap-3 border-t border-border p-4 sm:border-t-0 sm:border-l">
                            <div>
                              <div className="text-[11px] font-medium uppercase tracking-wide text-muted">
                                {t("Sơ đồ hạ tầng", "Topology map")}
                              </div>
                              <div className="mt-1 text-[16px] font-semibold text-text group-hover:text-accent">
                                {singleMap.name}
                              </div>
                              <div className="mt-1 text-[12px] text-muted">
                                {t(`Cập nhật ${ago(singleMap.updated_at)}`, `Updated ${ago(singleMap.updated_at)}`)}
                              </div>
                            </div>
                            <div className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-accent">
                              <span>{t("Mở sơ đồ tương tác", "Open interactive map")}</span>
                              <Icon name="right" size={13} />
                            </div>
                          </div>
                        </Link>
                      );
                    }
                    if (mapList.length > 1) {
                      return (
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(250px,100%),1fr))] gap-3">
                          {mapList.map((map) => (
                            <Link key={map.id} to={`/projects/${id}/maps/${map.id}`} className="proj-map-card group">
                              <MapPreview id={map.id} />
                              <div className="proj-map-card__foot">
                                <b className="truncate group-hover:text-accent">{map.name}</b>
                                <span className="whitespace-nowrap text-[12px] text-muted">{ago(map.updated_at)}</span>
                              </div>
                            </Link>
                          ))}
                        </div>
                      );
                    }
                    return (
                      <div className="py-6 text-center text-muted">
                        <p>{t("Chưa có sơ đồ kiến trúc nào.", "No architecture maps yet.")}</p>
                        {canMaps && (
                          <p className="mt-1 text-[12.5px]">
                            {t("Bấm Tạo sơ đồ để tự sinh từ VPC, Subnet và nhóm server.", "Click New map to auto-generate from VPCs, subnets and server groups.")}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {selectedDomain && (
        <DomainDetailPanel
          item={selectedDomain}
          onClose={() => setSelectedDomainId(null)}
          onEdit={() => setDomainEdit(selectedDomain)}
        />
      )}
      {domainEdit && (
        <DomainDialog
          record={domainEdit === "new" ? null : domainEdit}
          fixedProjectId={id}
          onClose={() => setDomainEdit(null)}
        />
      )}

      {dialog === "members" && members.data && <Members id={id} selected={members.data} onClose={close} />}
      {dialog === "map" && (
        <NewMapDialog
          projectId={id}
          defaultName={maps.data?.length ? "" : t("Tổng quan", "Overview")}
          servers={mine}
          domains={projectDomains}
          onClose={close}
          onCreated={async (mapId) => {
            await refresh();
            navigate(`/projects/${id}/maps/${mapId}`);
          }}
        />
      )}
    </div>
  );
}

function NewMapDialog({
  projectId,
  defaultName,
  servers,
  domains,
  onClose,
  onCreated,
}: {
  projectId: string;
  defaultName: string;
  servers: ServerRow[];
  domains: DomainRow[];
  onClose: () => void;
  onCreated: (mapId: string) => Promise<void>;
}) {
  const t = useT();
  const prefixes = usePrefixes();
  const firewall = useFirewall();
  const [autoGen, setAutoGen] = useState(true);
  const [env, setEnv] = useState<"" | Environment>("");

  return (
    <Dialog title={t("Tạo sơ đồ", "New map")} onClose={onClose}>
      <Form
        submit={t("Tạo và mở", "Create & open")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values, markSaved) => {
          let data = undefined;
          if (autoGen) {
            const [vpcs, peerings, securityGroups, dependencies] = await Promise.all([
              api<ProjectVpc[]>("GET", `/projects/${projectId}/vpcs`).catch(() => []),
              api<ProjectPeering[]>("GET", `/projects/${projectId}/peerings`).catch(() => []),
              api<ProjectSecurityGroup[]>("GET", `/projects/${projectId}/security-groups`).catch(() => []),
              api<ProjectDependency[]>("GET", `/projects/${projectId}/dependencies`).catch(() => []),
            ]);
            const generated = generateCloudMap({
              existing: { nodes: [], edges: [] },
              mode: "reset",
              environment: env,
              servers,
              vpcs,
              peerings,
              securityGroups,
              firewallRules: (firewall.data ?? []).filter((f) => f.project_id === projectId),
              domains,
              prefixes: prefixes.data ?? [],
              dependencies,
            });
            data = generated.data;
          }
          const view = await api<MapSummary | MapView>("POST", `/projects/${projectId}/maps`, {
            name: values.name,
            ...(data ? { data } : {}),
          });
          markSaved();
          await onCreated("map" in view ? view.map.id : view.id);
        }}
      >
        <Field label={t("Tên sơ đồ", "Map name")} name="name" defaultValue={defaultName} required maxLength={100} autoFocus />
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-subtle p-3">
          <input type="checkbox" className="checkbox mt-0.5" checked={autoGen} onChange={(e) => setAutoGen(e.target.checked)} />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-[13px]">{t("Tự sinh từ Cloud & Network", "Auto-generate from Cloud & Network")}</div>
            <div className="text-[12px] text-muted">
              {t(
                "Tự dựng Internet, Domain, Cloudflare, Firewall, các VPC, Cluster K8s, Server, Peering và đường nối Port từ Security Group / Firewall.",
                "Auto-builds Internet, Domains, Cloudflare, Firewall, VPC Zones, K8s Clusters, Servers, Peering, and SG/Firewall port links.",
              )}
            </div>
          </div>
        </label>
        {autoGen && (
          <div className="form-field">
            <label>{t("Lọc theo môi trường", "Filter by environment")}</label>
            <Dropdown
              value={env}
              options={[
                { value: "", label: t("Tất cả môi trường", "All environments") },
                ...Object.entries(ENVIRONMENTS).map(([k, label]) => ({ value: k, label })),
              ]}
              onChange={(v) => setEnv(v as "" | Environment)}
            />
          </div>
        )}
      </Form>
    </Dialog>
  );
}

function Members({ id, selected, onClose }: { id: string; selected: ProjectMember[]; onClose: () => void }) {
  const { lang, t } = useI18n();
  const projectRoles = projectRoleLabels(lang);
  const { canAssignProjectOwner, canAssignProjectBo } = useMe();
  const canAssign = (role: ProjectRole) =>
    role === "owner" ? canAssignProjectOwner : role === "member" || canAssignProjectBo(id);
  const roleOptions = (Object.keys(projectRoles) as ProjectRole[])
    .filter(canAssign)
    .map((key) => ({ value: key, label: projectRoles[key][0] }));
  const refresh = useRefresh();
  const [tab, setTab] = useState<"existing" | "create">("existing");
  const [roles, setRoles] = useState<Map<string, ProjectRole>>(() => new Map(selected.map((person) => [person.id, person.role])));
  const [query, setQuery] = useState("");
  const [created, setCreated] = useState<AccountWithPassword | null>(null);
  const people = useQuery({ queryKey: ["directory"], queryFn: () => api<Person[]>("GET", "/directory") });
  const lockedMembers = new Set(selected.filter((person) => !canAssign(person.role)).map((person) => person.id));

  if (created) return <AccountDelivery result={created} close={onClose} />;

  return (
    <Dialog draft={[...roles]} title={t("Thành viên dự án", "Project members")} wide onClose={onClose}>
      <Tabs
        label={t("Quản lý thành viên", "Manage members")}
        value={tab}
        onChange={setTab}
        items={[
          ["existing", t("Chọn tài khoản có sẵn", "Select existing accounts")],
          ["create", t("Tạo tài khoản mới", "Create new account")],
        ]}
      />
      {tab === "existing" ? (
        <>
          <p className="text-muted">
            {t("Chỉ Super Admin và Admin Dự án được thay đổi Owner. Các quản trị viên này và Owner của dự án được thay đổi BO.", "Only Super Admins and Project Admins can change Owners. These admins and project Owners can change BOs.")}
          </p>
          <Loaded query={people}>
            {(data) => (
              <Form
                submit={t(`Lưu ${roles.size} thành viên`, `Save ${roles.size} ${roles.size === 1 ? "member" : "members"}`)}
                actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
                onSubmit={async () => {
                  const members = [...roles.entries()].map(([user_id, role]) => ({ user_id, role }));
                  await api("PUT", `/projects/${id}/members`, { members });
                  await refresh();
                  toast(t("Đã cập nhật thành viên dự án", "Project members updated"));
                  onClose();
                }}
              >
                <input
                  className="input"
                  type="search"
                  aria-label={t("Tìm người", "Search people")}
                  placeholder={t("Tên, tài khoản hoặc email", "Name, account, or email")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <div className="max-h-80 overflow-y-auto">
                  {data
                    .filter((person) => matches(query, person.name, person.username, person.email))
                    .map((person) => {
                      const role = roles.get(person.id);
                      const checked = role !== undefined;
                      const locked = lockedMembers.has(person.id);
                      return (
                        <div key={person.id} className="list-item !cursor-default">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              className="checkbox"
                              checked={checked}
                              disabled={locked}
                              onChange={() => {
                                const next = new Map(roles);
                                if (checked) next.delete(person.id);
                                else next.set(person.id, "member");
                                setRoles(next);
                              }}
                            />
                            <span className="truncate font-medium">{person.name}</span>
                            <span className="truncate text-muted">{personDetail(person.username, person.email)}</span>
                          </label>
                          {checked &&
                            (!locked ? (
                              <Dropdown
                                compact
                                className="!w-[132px]"
                                aria-label={t(`Vai trò của ${person.name}`, `Role for ${person.name}`)}
                                value={role}
                                options={roleOptions}
                                onChange={(next) => {
                                  const updated = new Map(roles);
                                  updated.set(person.id, next as ProjectRole);
                                  setRoles(updated);
                                }}
                              />
                            ) : (
                              <span className="tag">{projectRoles[role][0]}</span>
                            ))}
                        </div>
                      );
                    })}
                </div>
              </Form>
            )}
          </Loaded>
        </>
      ) : (
        <Form
          submit={t("Tạo và thêm vào dự án", "Create & add to project")}
          actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
          onSubmit={async (values) => {
            const result = await api<AccountWithPassword>("POST", `/projects/${id}/members/create-user`, values);
            await refresh();
            setCreated(result);
          }}
        >
          <p className="text-muted">
            {t(
              "Tạo nhanh tài khoản mới (vai trò mặc định là Thành viên) và gửi mật khẩu tạm nếu đã cấu hình email.",
              "Quickly create a new account (defaults to Member) and email a temporary password if configured.",
            )}
          </p>
          <Field label={t("Họ tên", "Full name")} name="name" required autoFocus maxLength={100} />
          <UsernameField />
          <Field label="Email" name="email" type="email" required />
        </Form>
      )}
    </Dialog>
  );
}

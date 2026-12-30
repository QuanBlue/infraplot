import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, saveFile } from "../api/client";
import { useIssues, useNetworks, usePrefixes, useProjects, useRefresh, useServers } from "../api/queries";
import type { AuditEntry, LinkedServer, NewSecret, ProjectSecurityGroup, ProjectSubnet, RevealedSecret, SecretAccess, SecretInfo, SecretKind, ServerDetail as Detail, ServerService, ServerServiceKind, ServerServiceStatus } from "../api/types";
import { Attachments } from "../components/Attachments";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ReviewButton, ServerStatusLabel, formatStorage, serverRoleIcon, useServer } from "../components/ServerPanel";
import { ServiceTags } from "../components/ServiceTagsInput";
import { toast } from "../components/toast";
import {
  ActionButton,
  Breadcrumb,
  Button,
  CopyButton,
  Dialog,
  Dropdown,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loaded,
  OtpField,
  Panel,
  Row,
  SelectField,
  Status,
  Tabs,
  TextField,
} from "../components/ui";
import { serverBandwidthLabel } from "../lib/bandwidth";
import { copyText } from "../lib/clipboard";
import { ago, date, dateTime, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { contains } from "../lib/ip";
import { ENVIRONMENTS, issueLabels, secretKinds } from "../lib/labels";
import { useMe } from "../me";

type Tab = "overview" | "services" | "network" | "links" | "secrets" | "history";

export function ServerDetail() {
  const { lang, t } = useI18n();
  const issueText = issueLabels(lang);
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEditServers, canViewSecrets } = useMe();
  const query = useServer(id);
  const servers = useServers();
  const project = useProjects().data?.find((item) => item.id === query.data?.server.project_id);
  const issues = (useIssues().data ?? []).filter((issue) => issue.id === id);
  const refresh = useRefresh();
  const [params, setParams] = useSearchParams();
  const siblings = (servers.data ?? []).filter((server) => server.project_id === query.data?.server.project_id && server.status !== "retired");

  if (!query.data) {
    return (
      <Panel>
        <Loaded query={query}>{() => null}</Loaded>
      </Panel>
    );
  }
  const { server, ips } = query.data;
  const editable = canEditServers(server.project_id);
  const tabs: [Tab, string, number?][] = [
    ["overview", t("Tổng quan", "Overview")],
    ["services", t("Dịch vụ", "Services"), query.data.running_services.length || undefined],
    ["network", t("Mạng & port", "Network & ports")],
    ["links", t("Phụ thuộc", "Dependencies")],
  ];
  if (canViewSecrets(server.project_id)) tabs.push(["secrets", t("Đăng nhập", "Credentials")]);
  if (editable) tabs.push(["history", t("Lịch sử", "History")]);
  const tab = tabs.find(([key]) => key === params.get("tab"))?.[0] ?? "overview";
  const releasable = ips.length + (server.elastic_ip ? server.elastic_ip.split(", ").length : 0);
  const roleIcon = serverRoleIcon(server.role);

  return (
    <div className="proj-shell">
      <Breadcrumb
        items={[
          { label: t("Dự án", "Projects"), to: "/projects" },
          { label: server.project_name, to: `/projects/${server.project_id}` },
          { label: "Servers", to: `/projects/${server.project_id}?tab=servers` },
          { label: server.name },
        ]}
      />

      {/* Unified Full-Width Server Header Card */}
      <header className="proj-head-card">
        <div className="proj-head-card__top">
          <div className="proj-hero-icon flex h-12 w-12 flex-none items-center justify-center rounded-[11px] border">
            <Icon name={roleIcon} size={22} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="!text-[20px] !leading-7 !whitespace-normal [overflow-wrap:anywhere]">{server.name}</h1>
              <ServerStatusLabel server={server} live />
              <span className="tag">{ENVIRONMENTS[server.environment]}</span>
              {server.role && <span className="tag">{server.role}</span>}
              {server.server_group_name && (
                <Link
                  to={`/projects/${server.project_id}?tab=servers`}
                  className="tag inline-flex items-center gap-1 hover:!border-accent hover:!text-accent"
                >
                  <Icon name="cluster" size={12} />
                  {server.server_group_name}
                </Link>
              )}
              {server.vpc_name && (
                <Link
                  to={`/projects/${server.project_id}?tab=network`}
                  className="tag inline-flex items-center gap-1 hover:!border-accent hover:!text-accent"
                >
                  <Icon name="cloud" size={12} />
                  {server.vpc_name}
                </Link>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px]">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">IP</span>
                <span className="mono font-medium text-text">{server.primary_ip ?? t("Chưa có IP", "No IP")}</span>
                {server.primary_ip && <CopyButton small value={server.primary_ip} />}
              </span>
              {server.vip_ip && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">VIP</span>
                  <span className="mono font-medium text-text">{server.vip_ip}</span>
                  <CopyButton small value={server.vip_ip} />
                </span>
              )}
              {server.elastic_ip && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Elastic IP</span>
                  <span className="mono font-medium text-text">{server.elastic_ip}</span>
                  <CopyButton small value={server.elastic_ip} />
                </span>
              )}
              {server.vmid && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4 text-muted">
                  <span className="text-[11px] font-semibold uppercase tracking-wide">VMID</span>
                  <span className="mono text-text">{server.vmid}</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 border-l border-border pl-4 text-muted">
                <span>{t("Dự án", "Project")}:</span>
                <Link className="link font-medium" to={`/projects/${server.project_id}`}>
                  {server.project_name}
                </Link>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {siblings.length > 1 && (
              <div className="w-[210px] max-sm:w-full">
                <Dropdown
                  compact
                  aria-label={t("Chuyển nhanh server trong dự án", "Switch server in project")}
                  value={server.id}
                  options={siblings.map((item) => ({
                    value: item.id,
                    label: item.primary_ip ? `${item.name} · ${item.primary_ip}` : item.name,
                  }))}
                  onChange={(nextId) => {
                    if (nextId && nextId !== server.id) navigate(`/servers/${nextId}`);
                  }}
                />
              </div>
            )}
            {!!project?.maps && (
              <Link className="btn" to={`/projects/${server.project_id}`} title="Server map">
                <Icon name="map" size={14} />
                Server map
              </Link>
            )}
            {editable && (
              <Link className="btn" to={`/servers/new?copy=${server.id}`} title={t("Nhân bản", "Duplicate")} aria-label={t("Nhân bản", "Duplicate")}>
                <Icon name="duplicate" size={14} />
              </Link>
            )}
            {editable && (
              <Link className="btn btn--primary" to={`/servers/${server.id}/edit`}>
                <Icon name="edit" size={14} />
                {t("Sửa", "Edit")}
              </Link>
            )}
          </div>
        </div>

        {(issues.length > 0 || (editable && server.status === "retired" && releasable > 0)) && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border bg-subtle px-5 py-2.5">
            {issues.map((issue) => (
              <Status key={issue.issue} tone="warn">
                {issueText[issue.issue]}
              </Status>
            ))}
            <div className="flex-1" />
            {editable && issues.some((issue) => issue.issue === "not_reviewed") && <ReviewButton small server={server} />}
            {editable && server.status === "retired" && releasable > 0 && (
              <ActionButton
                small
                variant="danger"
                ask={t(
                  `Thu hồi ${releasable} IP? Các IP này sẽ trống để dùng cho server khác.`,
                  `Release ${releasable} ${releasable === 1 ? "IP" : "IPs"}? They will become available for other servers.`,
                )}
                action={async () => {
                  await api("POST", `/servers/${server.id}/release-ips`);
                  await refresh();
                  toast(t("Đã thu hồi IP", "IPs released"));
                }}
              >
                {t("Thu hồi IP", "Release IPs")}
              </ActionButton>
            )}
          </div>
        )}

        <div className="proj-head-card__tabs">
          <Tabs<Tab>
            label={t("Thông tin server", "Server details")}
            value={tab}
            onChange={(value) => setParams({ tab: value }, { replace: true })}
            items={tabs}
          />
        </div>
      </header>

      <div key={tab} className="swap flex flex-col gap-3">
        {tab === "overview" && <OverviewTab detail={query.data} editable={editable} onOpenServices={() => setParams({ tab: "services" }, { replace: true })} />}
        {tab === "services" && <ServicesTab detail={query.data} editable={editable} />}
        {tab === "network" && <NetworkTab detail={query.data} />}
        {tab === "links" && <LinksTab detail={query.data} />}
        {tab === "secrets" && <SecretsTab key={server.id} server={server.id} serverIp={server.primary_ip} projectId={server.project_id} />}
        {tab === "history" && editable && <HistoryTab server={server.id} />}
      </div>
    </div>
  );
}

const DISK_KIND_LABELS: Record<string, string> = {
  hdd: "HDD",
  ssd: "SSD",
  san: "SAN",
  ceph: "Ceph",
  local: "Local",
  nvme: "NVMe",
  nas: "NAS / NFS",
  other: "Other",
};

const SERVICE_KIND_LABELS: Record<ServerServiceKind, string> = {
  systemd: "Systemd",
  docker: "Docker",
  k8s: "Kubernetes",
  pm2: "PM2",
  supervisor: "Supervisor",
  web: "Web / Proxy",
  database: "Database",
  queue: "Queue / MQ",
  cache: "Cache",
  monitoring: "Monitoring",
  binary: "Binary / App",
  other: "Other",
};

function ServiceStatusBadge({ status }: { status: ServerServiceStatus }) {
  const t = useT();
  if (status === "running") return <Status tone="ok" live>{t("Đang chạy", "Running")}</Status>;
  if (status === "degraded") return <Status tone="warn">{t("Cảnh báo", "Degraded")}</Status>;
  return <Status tone="off">{t("Đã dừng", "Stopped")}</Status>;
}

function OverviewTab({ detail: { server, disks, running_services }, editable, onOpenServices }: { detail: Detail; editable: boolean; onOpenServices: () => void }) {
  const t = useT();
  const { canViewSecrets } = useMe();
  const showAccess = canViewSecrets(server.project_id) && !!server.access;
  const unit = (value: number | null, name: string) => (value ? `${number(value)} ${name}` : "");
  const bandwidth = serverBandwidthLabel(server);
  const totalDiskGb = disks.reduce((sum, d) => sum + (d.size_gb ?? 0), 0) || server.disk_gb || 0;
  const reviewOverdue = new Date(server.review_due) < new Date();

  return (
    <>
      {/* Hardware & Capacity KPI Strip */}
      <div className="proj-stats">
        <div className="proj-stat">
          <div className="proj-stat__head">
            <span>CPU</span>
            <span className="proj-stat__icon">
              <Icon name="cpu" size={14} />
            </span>
          </div>
          <div className="proj-stat__val mono">{server.cpu ? `${number(server.cpu)} vCPU` : "—"}</div>
          <div className="proj-stat__sub truncate">{server.os || t("Chưa khai báo OS", "OS not set")}</div>
        </div>
        <div className="proj-stat">
          <div className="proj-stat__head">
            <span>RAM</span>
            <span className="proj-stat__icon">
              <Icon name="layers" size={14} />
            </span>
          </div>
          <div className="proj-stat__val mono">{server.ram_gb ? `${number(server.ram_gb)} GB` : "—"}</div>
          <div className="proj-stat__sub truncate">
            {server.gpu
              ? `GPU: ${[server.gpu, unit(server.gpu_ram_gb, "GB")].filter(Boolean).join(" · ")}`
              : server.source || t("Chưa rõ nguồn", "Source not set")}
          </div>
        </div>
        <div className="proj-stat">
          <div className="proj-stat__head">
            <span>{t("Lưu trữ", "Storage")}</span>
            <span className="proj-stat__icon">
              <Icon name="storage" size={14} />
            </span>
          </div>
          <div className="proj-stat__val mono">{totalDiskGb > 0 ? formatStorage(totalDiskGb) : "—"}</div>
          <div className="proj-stat__sub">
            {disks.length > 0
              ? `${disks.length} ${t("ổ đĩa / phân vùng", disks.length === 1 ? "disk / partition" : "disks / partitions")}`
              : t("Chưa chia ổ đĩa chi tiết", "No disk breakdown")}
          </div>
        </div>
        <div className="proj-stat">
          <div className="proj-stat__head">
            <span>{t("Băng thông & Zone", "Bandwidth & Zone")}</span>
            <span className="proj-stat__icon">
              <Icon name="activity" size={14} />
            </span>
          </div>
          <div className="proj-stat__val mono truncate">{bandwidth || "—"}</div>
          <div className="proj-stat__sub truncate">
            {[server.zone, server.location].filter(Boolean).join(" · ") || t("Chưa rõ vị trí", "Location not set")}
          </div>
        </div>
      </div>

      {/* 2-Column Bento: Specs & Management */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="profile-card">
          <div className="profile-card__head">
            <div>
              <h2>{t("Cấu hình & Hạ tầng", "Specifications & Infrastructure")}</h2>
              <p>{t("Thông số phần cứng, hệ điều hành và vị trí triển khai.", "Hardware profile, OS, and deployment placement.")}</p>
            </div>
          </div>
          <div className="profile-card__body">
            <Row label={t("Nguồn", "Source")}>{server.source}</Row>
            <Row label="VMID" mono>{server.vmid}</Row>
            <Row label={t("Hệ điều hành", "Operating system")}>{server.os}</Row>
            {server.services && (
              <Row label={t("Dịch vụ đang chạy", "Running services")}>
                <ServiceTags value={server.services} />
              </Row>
            )}
            <Row label="CPU / RAM">{[unit(server.cpu, t("nhân", "cores")), unit(server.ram_gb, "GB")].filter(Boolean).join(" · ")}</Row>
            {!!server.gpu && <Row label="GPU">{[server.gpu, unit(server.gpu_ram_gb, "GB RAM")].filter(Boolean).join(", ")}</Row>}
            <Row label={t("Băng thông", "Bandwidth")}>{bandwidth}</Row>
            <Row label="Zone">{server.zone}</Row>
            <Row label={t("Vị trí", "Location")}>{server.location}</Row>
          </div>
        </section>

        <section className="profile-card">
          <div className="profile-card__head">
            <div>
              <h2>{t("Quản lý & Vận hành", "Ownership & Governance")}</h2>
              <p>{t("Người phụ trách, chu kỳ rà soát và lịch sử cập nhật.", "Responsible contacts, review cycle, and timestamps.")}</p>
            </div>
            {editable && <ReviewButton small server={server} />}
          </div>
          <div className="profile-card__body">
            <Row label={t("Dự án", "Project")}>
              <Link className="link" to={`/projects/${server.project_id}`}>
                {server.project_name}
              </Link>
            </Row>
            <Row label={t("Chức năng", "Role")}>{server.role}</Row>
            <Row label={t("Ngày thêm", "Added")}>{date(server.created_at)}</Row>
            <Row label={t("Rà soát gần nhất", "Last reviewed")}>{date(server.reviewed_at)}</Row>
            <Row label={t("Hạn rà soát tới", "Next review due")}>
              {reviewOverdue ? <Status tone="warn">{date(server.review_due)}</Status> : date(server.review_due)}
            </Row>
            <Row label={t("Cập nhật", "Updated")}>{dateTime(server.updated_at)}</Row>
          </div>
        </section>
      </div>

      {/* Running Services Summary Card */}
      <section className="profile-card">
        <div className="profile-card__head">
          <div className="flex items-center gap-2">
            <h2>{t("Dịch vụ đang chạy", "Running services")}</h2>
            <span className="proj-count-pill">{running_services.length}</span>
          </div>
          <Button small onClick={onOpenServices}>
            <Icon name="layers" size={13} />
            {editable ? t("Quản lý dịch vụ", "Manage services") : t("Xem tất cả", "View all")}
          </Button>
        </div>
        <div className="profile-card__body !p-0">
          {running_services.length > 0 ? (
            <div className="overflow-x-auto px-4 pb-2">
              <table className="table min-w-[600px]">
                <thead>
                  <tr>
                    <th className="w-[24%]">{t("Dịch vụ", "Service")}</th>
                    <th className="w-[14%]">{t("Loại", "Type")}</th>
                    <th className="w-[12%]">{t("Phiên bản", "Version")}</th>
                    <th className="w-[14%]">Port</th>
                    <th className="w-[14%]">{t("Trạng thái", "Status")}</th>
                    <th>{t("Cấu hình / Ghi chú", "Config / Note")}</th>
                  </tr>
                </thead>
                <tbody>
                  {running_services.map((svc, index) => (
                    <tr key={svc.id ?? `${svc.name}-${index}`}>
                      <th className="font-semibold">{svc.name}</th>
                      <td><span className="tag">{SERVICE_KIND_LABELS[svc.kind] ?? svc.kind}</span></td>
                      <td className="mono text-muted">{svc.version || "—"}</td>
                      <td className="mono">{svc.port || "—"}</td>
                      <td><ServiceStatusBadge status={svc.status} /></td>
                      <td className="text-muted !whitespace-normal [overflow-wrap:anywhere]">
                        {[svc.config_path, svc.note].filter(Boolean).join(" · ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-4 text-[13px] text-muted">
              {t("Chưa khai báo danh sách dịch vụ chi tiết chạy trên server này.", "No detailed running services declared on this server yet.")}
            </p>
          )}
        </div>
      </section>

      {/* Disks & Partitions Card */}
      <section className="profile-card">
        <div className="profile-card__head">
          <div className="flex items-center gap-2">
            <h2>{t("Ổ đĩa & Partition", "Disks & Partitions")}</h2>
            <span className="proj-count-pill">{disks.length}</span>
          </div>
          {editable && (
            <Link className="btn btn--small" to={`/servers/${server.id}/edit`}>
              <Icon name="edit" size={13} />
              {disks.length ? t("Sửa ổ đĩa", "Edit disks") : t("Thêm ổ đĩa", "Add disks")}
            </Link>
          )}
        </div>
        <div className="profile-card__body !p-0">
          {disks.length > 0 ? (
            <div className="overflow-x-auto px-4 pb-2">
              <table className="table min-w-[560px]">
                <thead>
                  <tr>
                    <th className="w-[34%]">ID</th>
                    <th className="w-[12%]">Partition</th>
                    <th className="w-[14%]">{t("Loại", "Type")}</th>
                    <th className="w-[16%]">{t("Dung lượng", "Capacity")}</th>
                    <th>{t("Ghi chú", "Note")}</th>
                  </tr>
                </thead>
                <tbody>
                  {disks.map((disk, index) => (
                    <tr key={`${disk.disk_id}-${disk.partition}-${index}`}>
                      <th className="mono !whitespace-normal [overflow-wrap:anywhere]">
                        {disk.disk_id ? (
                          <span className="inline-flex items-center gap-1.5">
                            {disk.disk_id} <CopyButton small value={disk.disk_id} />
                          </span>
                        ) : (
                          "—"
                        )}
                      </th>
                      <td className="mono">{disk.partition || "—"}</td>
                      <td>
                        <span className="tag">{DISK_KIND_LABELS[disk.kind] ?? disk.kind.toUpperCase()}</span>
                      </td>
                      <td className="mono tabular-nums">{disk.size_gb ? `${number(disk.size_gb)} GB` : "—"}</td>
                      <td className="!whitespace-normal [overflow-wrap:anywhere]">{disk.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-4 text-[13px] text-muted">
              {t("Chưa khai báo chi tiết ổ đĩa / partition.", "No detailed disks or partitions configured yet.")}
            </p>
          )}
        </div>
      </section>

      {/* Access & Notes Bento */}
      {(showAccess || server.note) && (
        <div className={`grid grid-cols-1 gap-3 ${showAccess && server.note ? "lg:grid-cols-2" : ""}`}>
          {showAccess && (
            <section className="profile-card">
              <div className="profile-card__head">
                <h2>{t("Cách truy cập", "Access")}</h2>
              </div>
              <div className="profile-card__body">
                <p className="whitespace-pre-wrap text-[13.5px] [overflow-wrap:anywhere]">{server.access}</p>
              </div>
            </section>
          )}
          {server.note && (
            <section className="profile-card">
              <div className="profile-card__head">
                <h2>{t("Ghi chú", "Notes")}</h2>
              </div>
              <div className="profile-card__body">
                <p className="whitespace-pre-wrap text-[13.5px] [overflow-wrap:anywhere]">{server.note}</p>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Attachments */}
      <section className="profile-card">
        <div className="profile-card__body">
          <Attachments parent={`server_id=${server.id}`} editable={editable} />
        </div>
      </section>
    </>
  );
}

function ServicesTab({ detail: { server, running_services }, editable }: { detail: Detail; editable: boolean }) {
  const t = useT();
  const refresh = useRefresh();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | ServerServiceStatus>("");
  const [editing, setEditing] = useState<ServerService | "new" | null>(null);

  const visible = running_services.filter((svc) => {
    if (statusFilter && svc.status !== statusFilter) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [svc.name, SERVICE_KIND_LABELS[svc.kind], svc.version, svc.port, svc.config_path, svc.note]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });

  return (
    <>
      <section className="profile-card">
        <div className="profile-card__head flex-wrap gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2>{t("Dịch vụ chạy trên server", "Services running on this server")}</h2>
              <span className="proj-count-pill">{running_services.length}</span>
            </div>
            <p>
              {t(
                "Khai báo chi tiết từng service (systemd, Docker, K8s, database, web…), port, phiên bản và đường dẫn cấu hình để dễ quản trị.",
                "Declare each running service (systemd, Docker, K8s, database, web…), port, version, and config path for easier administration.",
              )}
            </p>
          </div>
          {editable && (
            <Button variant="primary" onClick={() => setEditing("new")}>
              <Icon name="plus" size={14} />
              {t("Thêm dịch vụ", "Add service")}
            </Button>
          )}
        </div>
        <div className="profile-card__body gap-3">
          <div className="cluster">
            <input
              className="input !w-[260px] max-w-full"
              type="search"
              placeholder={t("Tìm tên dịch vụ, port, đường dẫn…", "Search service, port, path…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["", t("Tất cả", "All")],
                  ["running", t("Đang chạy", "Running")],
                  ["degraded", t("Cảnh báo", "Degraded")],
                  ["stopped", t("Đã dừng", "Stopped")],
                ] as const
              ).map(([key, label]) => (
                <Button key={key} small active={statusFilter === key} onClick={() => setStatusFilter(key)}>
                  {label}
                </Button>
              ))}
            </div>
          </div>

          {visible.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="table min-w-[780px]">
                <thead>
                  <tr>
                    <th className="w-[18%]">{t("Tên dịch vụ", "Service")}</th>
                    <th className="w-[12%]">{t("Loại", "Type")}</th>
                    <th className="w-[10%]">{t("Phiên bản", "Version")}</th>
                    <th className="w-[12%]">Port</th>
                    <th className="w-[12%]">{t("Trạng thái", "Status")}</th>
                    <th className="w-[20%]">{t("Đường dẫn cấu hình", "Config / Unit path")}</th>
                    <th>{t("Ghi chú", "Note")}</th>
                    {editable && <th className="w-[120px] text-right">{t("Thao tác", "Actions")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((svc, idx) => (
                    <tr key={svc.id ?? `${svc.name}-${idx}`}>
                      <th className="font-semibold">{svc.name}</th>
                      <td>
                        <span className="tag">{SERVICE_KIND_LABELS[svc.kind] ?? svc.kind}</span>
                      </td>
                      <td className="mono text-muted">{svc.version || "—"}</td>
                      <td className="mono">
                        {svc.port ? (
                          <span className="inline-flex items-center gap-1">
                            {svc.port}
                            <CopyButton small value={svc.port} />
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <ServiceStatusBadge status={svc.status} />
                      </td>
                      <td className="mono text-muted !whitespace-normal [overflow-wrap:anywhere]">
                        {svc.config_path ? (
                          <span className="inline-flex items-center gap-1">
                            <span>{svc.config_path}</span>
                            <CopyButton small value={svc.config_path} />
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="!whitespace-normal [overflow-wrap:anywhere]">{svc.note || "—"}</td>
                      {editable && (
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button small variant="quiet" onClick={() => setEditing(svc)}>
                              <Icon name="edit" size={13} />
                            </Button>
                            {svc.id && (
                              <ActionButton
                                small
                                variant="danger"
                                ask={t(`Xóa dịch vụ ${svc.name}?`, `Delete service ${svc.name}?`)}
                                action={async () => {
                                  await api("DELETE", `/servers/${server.id}/services/${svc.id}`);
                                  await refresh();
                                  toast(t(`Đã xóa ${svc.name}`, `Deleted ${svc.name}`));
                                }}
                              >
                                <Icon name="trash" size={13} />
                              </ActionButton>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title={
                running_services.length
                  ? t("Không có dịch vụ nào khớp bộ lọc", "No services match your filter")
                  : t("Chưa khai báo dịch vụ nào", "No services declared yet")
              }
            >
              {editable && !running_services.length && (
                <Button variant="primary" onClick={() => setEditing("new")}>
                  <Icon name="plus" size={14} />
                  {t("Thêm dịch vụ đầu tiên", "Add first service")}
                </Button>
              )}
            </Empty>
          )}
        </div>
      </section>

      {editing && (
        <ServiceDialog
          serverId={server.id}
          service={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await refresh();
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function ServiceDialog({
  serverId,
  service,
  onClose,
  onSaved,
}: {
  serverId: string;
  service: ServerService | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(service?.name ?? "");
  const [kind, setKind] = useState<ServerServiceKind>(service?.kind ?? "systemd");
  const [version, setVersion] = useState(service?.version ?? "");
  const [port, setPort] = useState(service?.port ?? "");
  const [status, setStatus] = useState<ServerServiceStatus>(service?.status ?? "running");
  const [configPath, setConfigPath] = useState(service?.config_path ?? "");
  const [note, setNote] = useState(service?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const payload: ServerService = {
      name: name.trim(),
      kind,
      version: version.trim(),
      port: port.trim(),
      status,
      config_path: configPath.trim(),
      note: note.trim(),
    };
    try {
      if (service?.id) {
        await api("PATCH", `/servers/${serverId}/services/${service.id}`, payload);
        toast(t(`Đã cập nhật ${payload.name}`, `Updated ${payload.name}`));
      } else {
        await api("POST", `/servers/${serverId}/services`, payload);
        toast(t(`Đã thêm ${payload.name}`, `Added ${payload.name}`));
      }
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={service ? t("Sửa dịch vụ", "Edit service") : t("Thêm dịch vụ chạy trên server", "Add running service")} onClose={onClose}>
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        <ErrorMessage error={error} />
        <Field
          label={t("Tên dịch vụ", "Service name")}
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("vd: nginx, postgresql, redis, api-gateway…", "e.g. nginx, postgresql, redis, api-gateway…")}
          required
          autoFocus
          maxLength={120}
        />
        <div className="form-grid">
          <div className="form-field">
            <label>{t("Loại", "Type")}</label>
            <Dropdown
              value={kind}
              options={(Object.keys(SERVICE_KIND_LABELS) as ServerServiceKind[]).map((k) => ({
                value: k,
                label: SERVICE_KIND_LABELS[k],
              }))}
              onChange={(v) => setKind(v as ServerServiceKind)}
            />
          </div>
          <div className="form-field">
            <label>{t("Trạng thái", "Status")}</label>
            <Dropdown
              value={status}
              options={[
                { value: "running", label: t("Đang chạy", "Running") },
                { value: "degraded", label: t("Cảnh báo", "Degraded") },
                { value: "stopped", label: t("Đã dừng", "Stopped") },
              ]}
              onChange={(v) => setStatus(v as ServerServiceStatus)}
            />
          </div>
        </div>
        <div className="form-grid">
          <Field label={t("Phiên bản", "Version")} name="version" className="mono" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="vd: 1.24, 17.2, v2.4" maxLength={80} />
          <Field label="Port" name="port" className="mono" value={port} onChange={(e) => setPort(e.target.value)} placeholder="vd: 80/443, 5432, 8080" maxLength={80} />
        </div>
        <Field
          label={t("Đường dẫn cấu hình / Unit / Compose", "Config / Unit / Compose path")}
          name="config_path"
          className="mono"
          value={configPath}
          onChange={(e) => setConfigPath(e.target.value)}
          placeholder="vd: /etc/nginx/nginx.conf hoặc /opt/app/docker-compose.yml"
          maxLength={400}
        />
        <TextField label={t("Ghi chú vận hành", "Operational note")} name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t("Lệnh restart, đường dẫn log, phụ thuộc…", "Restart command, log path, notes…")} />
        <div className="cluster pt-1">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("Đang lưu…", "Saving…") : t("Lưu dịch vụ", "Save service")}
          </Button>
          <Button disabled={busy} onClick={onClose}>
            {t("Hủy", "Cancel")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The Security Groups attached to a server, and all their inbound & outbound rules. */
function useSecurityGroupRules(server: Detail["server"]) {
  const projectSgs = useQuery({
    queryKey: ["project-sgs", server.project_id],
    queryFn: () => api<ProjectSecurityGroup[]>("GET", `/projects/${server.project_id}/security-groups`),
    enabled: (server.security_group_ids?.length ?? 0) > 0,
  });
  const groups = (projectSgs.data ?? []).filter((sg) => (server.security_group_ids ?? []).includes(sg.id));
  const rules = groups
    .flatMap((sg) => sg.rules.map((r) => ({ ...r, group: sg.name })))
    .sort((a, b) => {
      if (a.direction !== b.direction) return a.direction === "inbound" ? -1 : 1;
      return a.group.localeCompare(b.group);
    });
  return { groups, rules };
}

function NetworkTab({ detail: { server, ips, ports } }: { detail: Detail }) {
  const t = useT();
  const { canViewIpam } = useMe();
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const bandwidth = serverBandwidthLabel(server);
  const { groups: linkedSgs } = useSecurityGroupRules(server);
  const mapped = canViewIpam();
  const subnets = useQuery({
    queryKey: ["project-subnets", server.project_id],
    queryFn: () => api<ProjectSubnet[]>("GET", `/projects/${server.project_id}/subnets`),
  });

  return (
    <>
      {(server.vip_ip || server.elastic_ip || server.elastic_ip_id || bandwidth || server.vpc_name || linkedSgs.length > 0) && (
        <div className="proj-stats">
          {server.vpc_name && (
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>VPC</span>
                <Icon name="cloud" size={15} />
              </div>
              <div className="pt-1">
                <Link className="link inline-flex items-center gap-1.5 text-[15px] font-semibold" to={`/projects/${server.project_id}?tab=network`}>
                  {server.vpc_name}
                </Link>
              </div>
            </div>
          )}
          {linkedSgs.length > 0 && (
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>Security Groups</span>
                <Icon name="shield" size={15} />
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {linkedSgs.map((sg) => (
                  <Link key={sg.id} className="tag hover:!border-accent hover:!text-accent" to={`/projects/${server.project_id}?tab=network`}>
                    {sg.name}
                  </Link>
                ))}
              </div>
            </div>
          )}
          {server.vip_ip && (
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>IP VIP</span>
                <Icon name="balance" size={15} />
              </div>
              <div className="cluster justify-between pt-1">
                <span className="mono text-[15px] font-semibold">{server.vip_ip}</span>
                <CopyButton small value={server.vip_ip} />
              </div>
            </div>
          )}
          {(server.elastic_ip || server.elastic_ip_id) && (
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>Elastic IP</span>
                <Icon name="globe" size={15} />
              </div>
              {server.elastic_ip && (
                <div className="cluster justify-between pt-1">
                  <span className="mono text-[15px] font-semibold">{server.elastic_ip}</span>
                  <CopyButton small value={server.elastic_ip} />
                </div>
              )}
              {server.elastic_ip_id && (
                <div className="cluster justify-between pt-1">
                  <span className="mono min-w-0 text-[12px] text-muted [overflow-wrap:anywhere]">{server.elastic_ip_id}</span>
                  <CopyButton small value={server.elastic_ip_id} />
                </div>
              )}
            </div>
          )}
          {bandwidth && (
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Băng thông", "Bandwidth")}</span>
                <Icon name="activity" size={15} />
              </div>
              <div className="pt-1 mono text-[15px] font-semibold">{bandwidth}</div>
            </div>
          )}
        </div>
      )}

      <section className="profile-card">
        <div className="profile-card__head">
          <div className="flex items-center gap-2">
            <h2>{t("Địa chỉ IP & MAC", "IP & MAC addresses")}</h2>
            <span className="proj-count-pill">{ips.length}</span>
          </div>
        </div>
        <div className="profile-card__body !p-0">
          {ips.length > 0 ? (
            <div className="overflow-x-auto px-4 pb-2">
              <table className="table min-w-[960px]">
                <thead>
                  <tr>
                    <th className="w-[18%]">IP</th>
                    <th className="w-[18%]">MAC</th>
                    <th className="w-[11%]">{t("Loại", "Type")}</th>
                    {mapped && (
                      <>
                        <th>{t("Vùng, dải mạng", "Network, prefix")}</th>
                        <th className="w-[8%]">VLAN</th>
                        <th className="w-[13%]">Gateway</th>
                      </>
                    )}
                    <th className="w-[18%]">VPC / Subnet</th>
                    <th className="w-[16%]">ID</th>
                    <th>{t("Ghi chú", "Note")}</th>
                  </tr>
                </thead>
                <tbody>
                  {ips.map((ip) => {
                    const prefix = prefixes.data?.find((item) => item.network_id === ip.network_id && contains(item.cidr, ip.address));
                    return (
                      <tr key={ip.network_id + ip.address}>
                        <th className="mono">
                          <span className="inline-flex items-center gap-1.5">
                            {ip.address}
                            <CopyButton small value={ip.address} />
                          </span>
                        </th>
                        <td className="mono text-muted">{ip.mac || "—"}</td>
                        <td>
                          <span className={`tag ${ip.is_primary ? "!border-accent/40 !text-accent" : ""}`}>
                            {ip.is_primary ? t("IP chính", "Primary") : t("IP phụ", "Secondary")}
                          </span>
                        </td>
                        {mapped && (
                          <>
                            <td>
                              {networks.data?.find((item) => item.id === ip.network_id)?.name} <span className="mono text-muted">{prefix?.cidr}</span>
                            </td>
                            <td className="mono">{prefix?.vlan}</td>
                            <td className="mono">{prefix?.gateway}</td>
                          </>
                        )}
                        <td className="!whitespace-normal [overflow-wrap:anywhere]">
                          {subnets.data
                            ?.filter((s) => s.network_id === ip.network_id && contains(s.cidr, ip.address))
                            .map((s) => `${s.vpc_name} / ${s.name}`)
                            .join(", ") || "—"}
                        </td>
                        <td className="mono text-[12px] !whitespace-normal [overflow-wrap:anywhere]">
                          {ip.external_id ? (
                            <span className="inline-flex items-center gap-1">
                              {ip.external_id} <CopyButton small value={ip.external_id} />
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td title={ip.note}>{ip.note}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-4 text-[13px] text-muted">{t("Server này không còn giữ IP nào.", "This server holds no IP addresses.")}</p>
          )}
        </div>
      </section>

      <OpenPorts server={server} legacy={ports} />
    </>
  );
}

function OpenPorts({ server, legacy }: { server: Detail["server"]; legacy: Detail["ports"] }) {
  const t = useT();
  const { groups, rules } = useSecurityGroupRules(server);
  const [direction, setDirection] = useState<"all" | "inbound" | "outbound">("all");
  const inboundCount = rules.filter((r) => r.direction === "inbound").length;
  const outboundCount = rules.filter((r) => r.direction === "outbound").length;
  const visible = direction === "all" ? rules : rules.filter((r) => r.direction === direction);
  return (
    <section className="profile-card">
      <div className="profile-card__head flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <h2>{t("Port đang mở (theo Security Group)", "Open ports (from Security Groups)")}</h2>
          <span className="proj-count-pill">{rules.length}</span>
        </div>
        {rules.length > 0 && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("Lọc chiều lưu lượng", "Filter traffic direction")}>
            {(
              [
                ["all", t(`Tất cả (${rules.length})`, `All (${rules.length})`)],
                ["inbound", `Inbound (${inboundCount})`],
                ["outbound", `Outbound (${outboundCount})`],
              ] as const
            ).map(([key, label]) => (
              <Button key={key} small active={direction === key} onClick={() => setDirection(key)}>
                {label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="profile-card__body !p-0">
        {visible.length > 0 ? (
          <div className="overflow-x-auto px-4 pb-2">
            <table className="table min-w-[760px]">
              <thead>
                <tr>
                  <th className="w-[110px]">{t("Chiều", "Direction")}</th>
                  <th className="w-[12%]">Port</th>
                  <th className="w-[10%]">{t("Giao thức", "Protocol")}</th>
                  <th className="w-[24%]">
                    {direction === "inbound"
                      ? t("Cho phép từ", "Allowed from")
                      : direction === "outbound"
                        ? t("Cho phép tới", "Allowed to")
                        : t("Nguồn / Đích", "Source / Destination")}
                  </th>
                  <th className="w-[22%]">Security Group</th>
                  <th>{t("Ghi chú", "Note")}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r, i) => {
                  const isInbound = r.direction === "inbound";
                  return (
                    <tr key={`${r.group}-${r.direction}-${r.protocol}-${r.port}-${r.cidr_or_sg}-${i}`}>
                      <td>
                        <span
                          className={`tag font-semibold ${
                            isInbound
                              ? "!border-accent/35 !bg-accent-soft !text-accent"
                              : "!border-warn/35 !bg-warn/10 !text-warn"
                          }`}
                        >
                          {isInbound ? "Inbound" : "Outbound"}
                        </span>
                      </td>
                      <th className="mono">{r.port || "All"}</th>
                      <td>
                        <span className="tag mono">{r.protocol.toUpperCase()}</span>
                      </td>
                      <td className="mono !whitespace-normal [overflow-wrap:anywhere]">{r.cidr_or_sg}</td>
                      <td className="!whitespace-normal [overflow-wrap:anywhere]">{r.group}</td>
                      <td className="!whitespace-normal [overflow-wrap:anywhere]">{r.note}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-5 py-4 text-[13px] text-muted">
            <p>
              {rules.length > 0
                ? t(
                    direction === "inbound"
                      ? "Không có rule Inbound nào trong các Security Group của server."
                      : "Không có rule Outbound nào trong các Security Group của server.",
                    direction === "inbound"
                      ? "No inbound rules found in this server's Security Groups."
                      : "No outbound rules found in this server's Security Groups.",
                  )
                : groups.length
                  ? t("Security Group của server chưa có rule Inbound/Outbound nào.", "The server's Security Groups have no inbound or outbound rules.")
                  : t("Server chưa gắn Security Group.", "No Security Group is attached to this server.")}
            </p>
            {legacy.length > 0 && (
              <p className="mt-1.5">
                {t("Port nhập tay trước đây", "Ports entered earlier")}:{" "}
                <span className="mono text-text">{legacy.map((p) => `${p.port}/${p.protocol}`).join(", ")}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function LinksTab({ detail: { server, depends_on, used_by } }: { detail: Detail }) {
  const t = useT();
  return (
    <>
      <div className="notice">
        <Icon name="info" size={16} />
        <span>
          {used_by.length
            ? t(
                `Nếu ${server.name} dừng, ${used_by.length} server gọi tới nó sẽ bị ảnh hưởng.`,
                `If ${server.name} goes down, ${used_by.length} dependent ${used_by.length === 1 ? "server" : "servers"} will be affected.`,
              )
            : t(`Chưa ghi nhận server nào gọi tới ${server.name}.`, `No servers are recorded as depending on ${server.name}.`)}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Links title={t(`Server gọi tới ${server.name}`, `Servers depending on ${server.name}`)} links={used_by} />
        <Links title={t(`${server.name} gọi tới`, `${server.name} depends on`)} links={depends_on} />
      </div>
    </>
  );
}

function Links({ title, links }: { title: string; links: LinkedServer[] }) {
  const t = useT();
  return (
    <section className="profile-card">
      <div className="profile-card__head">
        <div className="flex items-center gap-2">
          <h2>{title}</h2>
          <span className="proj-count-pill">{links.length}</span>
        </div>
      </div>
      <div className="profile-card__body !p-0">
        {links.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-muted">{t("Không có server nào.", "No servers.")}</p>
        ) : (
          <div className="overflow-x-auto px-4 pb-2">
            <table className="table">
              <thead>
                <tr>
                  <th>Server</th>
                  <th>IP</th>
                  <th>{t("Kết nối", "Connection")}</th>
                </tr>
              </thead>
              <tbody>
                {links.map((link) => (
                  <tr key={link.server_id}>
                    <th>
                      {link.name ? (
                        <Link className="link" to={`/servers/${link.server_id}`}>
                          {link.name}
                        </Link>
                      ) : (
                        <span className="font-normal text-muted">{t("Server thuộc dự án khác", "Server in another project")}</span>
                      )}
                    </th>
                    <td className="mono">{link.primary_ip}</td>
                    <td className="mono">{link.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function HistoryTab({ server }: { server: string }) {
  const t = useT();
  const changes = useQuery({
    queryKey: ["changes", server],
    queryFn: () => api<AuditEntry[]>("GET", `/changes?server_id=${server}`),
  });
  return (
    <section className="profile-card">
      <div className="profile-card__head">
        <h2>{t("Lịch sử thay đổi", "Change history")}</h2>
      </div>
      <div className="profile-card__body">
        <Loaded query={changes}>{(entries) => <History entries={entries} />}</Loaded>
      </div>
    </section>
  );
}

/** Seconds a revealed value stays on screen. */
const VISIBLE_FOR = 30;

function CopyCredential({ value, label }: { value: string; label: string }) {
  const t = useT();
  // The shared CopyButton includes short values in its toast.
  return (
    <Button
      small
      aria-label={label}
      onClick={async () => {
        const copied = await copyText(value);
        toast(copied ? t("Đã chép", "Copied") : t("Hãy chọn và chép bằng tay.", "Please select and copy manually."));
      }}
    >
      <Icon name="copy" size={13} />
      {t("Sao chép", "Copy")}
    </Button>
  );
}

function CredentialValue({ secret, shown }: { secret: SecretInfo; shown: RevealedSecret }) {
  const t = useT();
  const multiline = secret.kind === "ssh_key" || secret.kind === "certificate" || /[\r\n]/.test(shown.value);
  const slug = secret.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "credential";
  const filename = shown.file_name || `${slug}.pem`;
  return (
    <div className="flex flex-col gap-2 py-1">
      <div className="flex flex-wrap items-start gap-2">
        {multiline ? (
          <pre className="mono max-h-48 min-w-0 flex-1 overflow-auto rounded-md border border-border bg-subtle p-2.5 text-[11.5px] select-all">{shown.value}</pre>
        ) : (
          <span className="mono min-w-0 flex-1 break-all whitespace-pre-wrap select-all">{shown.value}</span>
        )}
        <CopyCredential value={shown.value} label={t("Sao chép giá trị", "Copy value")} />
        {multiline && (
          <Button small title={filename} onClick={() => saveFile(new Blob([shown.value], { type: "text/plain;charset=utf-8" }), filename)}>
            <Icon name="download" size={13} />
            {t("Tải xuống", "Download")} {filename.match(/\.[a-z0-9]+$/i)?.[0] ?? ""}
          </Button>
        )}
      </div>
      {shown.passphrase && (
        <div className="flex items-center gap-2 border-t border-border pt-2">
          <span className="font-medium">Passphrase</span>
          <span className="mono min-w-0 flex-1 break-all whitespace-pre-wrap select-all">{shown.passphrase}</span>
          <CopyCredential value={shown.passphrase} label={t("Sao chép passphrase", "Copy passphrase")} />
        </div>
      )}
    </div>
  );
}

function SecretsTab({ server, serverIp, projectId }: { server: string; serverIp: string | null; projectId: string }) {
  const { lang, t } = useI18n();
  const kinds = secretKinds(lang);
  const { canViewSecrets, canEditSecrets, user } = useMe();
  const mayView = canViewSecrets(projectId);
  const mayEdit = canEditSecrets(projectId);
  const client = useQueryClient();
  const path = `/servers/${server}/secrets`;
  const list = useQuery({ queryKey: ["secrets", server], queryFn: () => api<SecretInfo[]>("GET", path) });
  const log = useQuery({
    queryKey: ["secret-log", server],
    queryFn: () => api<SecretAccess[]>("GET", `/servers/${server}/secret-log`),
    enabled: mayEdit,
  });
  const [editing, setEditing] = useState<SecretInfo | "new" | null>(null);
  const [revealing, setRevealing] = useState<SecretInfo | null>(null);
  const [shown, setShown] = useState<(RevealedSecret & { id: string; left: number }) | null>(null);
  const reload = () =>
    Promise.all([client.invalidateQueries({ queryKey: ["secrets", server] }), client.invalidateQueries({ queryKey: ["secret-log", server] })]);

  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(shown.left > 1 ? { ...shown, left: shown.left - 1 } : null), 1000);
    return () => clearTimeout(timer);
  }, [shown]);

  if (!user.two_factor) {
    return (
      <section className="profile-card">
        <div className="profile-card__body">
          <Empty title={t("Cần bật xác thực hai lớp", "Two-factor authentication required")}>
            {t(
              "Thông tin đăng nhập chỉ mở được khi tài khoản của bạn có xác thực hai lớp.",
              "Server credentials can only be viewed when two-factor authentication is enabled on your account.",
            )}
            <Link className="btn btn--primary" to="/profile">
              {t("Mở hồ sơ để bật", "Open profile to enable")}
            </Link>
          </Empty>
        </div>
      </section>
    );
  }
  return (
    <>
      <section className="profile-card">
        <div className="profile-card__head">
          <div>
            <h2>{t("Thông tin đăng nhập", "Credentials")}</h2>
            <p>
              {t(
                "Mỗi lần xem thông tin đăng nhập đều cần mã hai lớp và được ghi lại, kèm tên bạn và thời gian.",
                "Every reveal requires a 2FA code and is logged with your name and timestamp.",
              )}
            </p>
          </div>
          {mayEdit && (
            <Button small variant="primary" onClick={() => setEditing("new")}>
              <Icon name="plus" size={13} />
              {t("Thêm", "Add")}
            </Button>
          )}
        </div>
        <div className="profile-card__body !p-0">
          <Loaded query={list}>
            {(secrets) =>
              secrets.length ? (
                <div className="overflow-x-auto px-4 pb-2">
                  <table className="table table--wrap min-w-[720px]">
                    <thead>
                      <tr>
                        <th className="w-[31%]">{t("Tên", "Label")}</th>
                        <th className="w-[16%]">{t("Tài khoản", "Username")}</th>
                        <th>{t("Giá trị", "Value")}</th>
                        <th className="w-[14%]">{t("Đổi lần cuối", "Last changed")}</th>
                        <th className="w-[150px]">
                          <span className="sr-only">{t("Thao tác", "Actions")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {secrets.map((secret) => {
                        const revealed = shown?.id === secret.id ? shown : null;
                        const endpoint = secret.host || (secret.kind === "db_account" ? serverIp : "");
                        const details = [
                          secret.db_engine,
                          secret.database_name && `schema: ${secret.database_name}`,
                          secret.file_name,
                          `${endpoint ?? ""}${secret.port ? `:${secret.port}` : ""}`,
                        ].filter(Boolean);
                        return (
                          <Fragment key={secret.id}>
                            <tr>
                              <th scope="row" className="[overflow-wrap:anywhere]">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {secret.label}
                                  <span className="tag font-normal">{kinds[secret.kind]}</span>
                                  {secret.has_passphrase && <span className="tag font-normal">Passphrase</span>}
                                </div>
                                {!!details.length && (
                                  <div className="mt-1 flex flex-wrap gap-1 font-normal">
                                    {details.map((detail, index) => (
                                      <span key={index} className="tag mono !whitespace-normal">{detail}</span>
                                    ))}
                                  </div>
                                )}
                                {secret.note && <div className="mt-1 text-xs font-normal whitespace-pre-wrap text-muted">{secret.note}</div>}
                              </th>
                              <td className="mono break-all">{secret.username || "—"}</td>
                              <td className="mono">
                                {revealed ? (
                                  <div className="flex flex-col gap-1" role="timer">
                                    {t(`Ẩn sau ${revealed.left} giây`, `Hiding in ${revealed.left}s`)}
                                    <span className="meter"><i style={{ width: `${(revealed.left / VISIBLE_FOR) * 100}%` }} /></span>
                                  </div>
                                ) : "••••••••••"}
                              </td>
                              <td>{date(secret.updated_at)}</td>
                              <td>
                                <div className="cluster justify-end">
                                  {revealed ? (
                                    <Button small onClick={() => setShown(null)}>{t("Ẩn", "Hide")}</Button>
                                  ) : (
                                    <>
                                      {mayView && <Button small onClick={() => setRevealing(secret)}>{t("Hiện", "Reveal")}</Button>}
                                      {mayEdit && <Button small onClick={() => setEditing(secret)}>{t("Sửa", "Edit")}</Button>}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {revealed && (
                              <tr>
                                <td colSpan={5}><CredentialValue secret={secret} shown={revealed} /></td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-5">
                  <Empty title={t("Chưa lưu thông tin đăng nhập nào", "No credentials saved yet")}>
                    {t("Thông tin đăng nhập được mã hóa trước khi lưu.", "Credentials are encrypted before saving.")}
                  </Empty>
                </div>
              )
            }
          </Loaded>
        </div>
      </section>
      {!!log.data?.length && (
        <section className="profile-card">
          <div className="profile-card__head">
            <h2>{t("Lượt xem gần đây", "Recent views")}</h2>
          </div>
          <div className="profile-card__body">
            <div className="timeline">
              {log.data.slice(0, 20).map((entry) => [
                <time key={`${entry.id}t`} className="text-muted" title={dateTime(entry.at)}>
                  {ago(entry.at)}
                </time>,
                <span key={entry.id}>
                  <b>{entry.user_email}</b> {t("đã xem", "viewed")} {entry.label} <span className="mono text-muted">{entry.ip}</span>
                </span>,
              ])}
            </div>
          </div>
        </section>
      )}
      <ErrorMessage error={log.error} />
      {revealing && (
        <Dialog title={t(`Hiện ${revealing.label}`, `Reveal ${revealing.label}`)} onClose={() => setRevealing(null)}>
          <Form
            submit={t("Hiện", "Reveal")}
            actions={<Button onClick={() => setRevealing(null)}>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async (values) => {
              const revealed = await api<RevealedSecret>("POST", `/secrets/${revealing.id}/reveal`, values);
              setShown({ id: revealing.id, ...revealed, left: VISIBLE_FOR });
              setRevealing(null);
              await reload();
            }}
          >
            <OtpField
              label={t("Mã 6 số trong ứng dụng xác thực", "6-digit authenticator code")}
              hint={t(`Giá trị sẽ tự ẩn sau ${VISIBLE_FOR} giây.`, `Value hides automatically after ${VISIBLE_FOR} seconds.`)}
            />
          </Form>
        </Dialog>
      )}
      {editing && (
        <SecretDialog
          path={path}
          serverIp={serverIp}
          secret={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </>
  );
}

const DB_ENGINES = ["PostgreSQL", "MySQL", "MariaDB", "Apache Doris", "ClickHouse", "Oracle", "SQL Server", "MongoDB", "Redis", "Elasticsearch"];
const KEY_EXTENSIONS = ".pem,.key,.crt,.pub,.ppk";

function SecretDialog(props: {
  path: string;
  serverIp: string | null;
  secret: SecretInfo | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { lang, t } = useI18n();
  const kinds = secretKinds(lang);
  const { secret, serverIp, onDone } = props;
  const [kind, setKind] = useState<SecretKind>(secret?.kind ?? "password");
  const [fileName, setFileName] = useState(secret?.file_name ?? "");
  const [content, setContent] = useState("");
  const [reading, setReading] = useState(false);
  const [clearPassphrase, setClearPassphrase] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const database = kind === "db_account";
  const ssh = kind === "ssh_key";
  const file = ssh || kind === "certificate";
  const keepHint = secret ? t("Để trống nếu không đổi.", "Leave blank to keep unchanged.") : undefined;
  const value = { name: "value", required: !secret, hint: keepHint };

  async function readFile(selected: File) {
    if (!KEY_EXTENSIONS.split(",").some((ext) => selected.name.toLowerCase().endsWith(ext))) {
      return toast(t("Định dạng tệp không được hỗ trợ.", "Unsupported file type."));
    }
    if (!selected.size || selected.size > 65_536) {
      return toast(t("Tệp phải có nội dung và không quá 64 KiB.", "Choose a nonempty file up to 64 KiB."));
    }
    setReading(true);
    try {
      const text = await selected.text();
      if (text.includes("\u0000") || text.includes("\uFFFD")) {
        return toast(t("Hãy chọn tệp văn bản UTF-8.", "Choose a UTF-8 text file."));
      }
      setContent(text);
      setFileName(selected.name);
    } catch {
      toast(t("Không đọc được tệp.", "Could not read the file."));
    } finally {
      setReading(false);
    }
  }

  return (
    <Dialog
      wide
      title={secret ? t(`Sửa ${secret.label}`, `Edit ${secret.label}`) : t("Thêm thông tin đăng nhập", "Add credential")}
      onClose={props.onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={props.onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          if (reading) throw new Error(t("Vui lòng đợi đọc xong tệp.", "Please wait for the file to load."));
          const input: NewSecret = {
            kind,
            label: values.label ?? "",
            username: values.username ?? secret?.username ?? "",
            db_engine: values.db_engine,
            database_name: values.database_name,
            host: values.host,
            port: values.port,
            file_name: values.file_name,
            note: values.note,
            // FormData normalizes textarea line endings. Keep uploaded content intact.
            value: file ? content : values.value ?? "",
            passphrase: clearPassphrase ? "" : values.passphrase || undefined,
          };
          if (secret) {
            await api("PATCH", `/secrets/${secret.id}`, { ...input, value: input.value || null, version: secret.version });
          } else await api("POST", props.path, input);
          toast(t("Đã lưu", "Saved"));
          await onDone();
        }}
      >
        <div className="grid gap-3.5 sm:grid-cols-2">
          <SelectField
            label={t("Loại", "Type")}
            name="kind"
            value={kind}
            disabled={!!secret || reading}
            onChange={(event) => {
              setKind(event.target.value as SecretKind);
              setFileName("");
              setContent("");
            }}
          >
            {Object.entries(kinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </SelectField>
          <Field label={t("Tên", "Label")} name="label" defaultValue={secret?.label} placeholder={t("vd: SSH quản trị", "e.g. Admin SSH")} required maxLength={200} />
        </div>
        {database && (
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field
              label={t("Hệ quản trị CSDL", "DB engine")}
              name="db_engine"
              list="db-engines"
              defaultValue={secret?.db_engine}
              placeholder={t("Chọn hoặc nhập tên", "Select or type a name")}
              maxLength={80}
            />
            <datalist id="db-engines">
              {DB_ENGINES.map((engine) => <option key={engine} value={engine} />)}
            </datalist>
            <Field
              label={t("Cơ sở dữ liệu / Schema", "Database / Schema")}
              name="database_name"
              defaultValue={secret?.database_name}
              placeholder={t("vd: dms_prod / public", "e.g. dms_prod / public")}
              maxLength={200}
            />
          </div>
        )}
        {file && (
          <div className="grid items-end gap-3.5 sm:grid-cols-2">
            <Field
              label={t("Tên tệp", "File name")}
              name="file_name"
              value={fileName}
              onChange={(event) => setFileName(event.target.value)}
              placeholder={t("vd: prod-doris.pem", "e.g. prod-doris.pem")}
              maxLength={200}
              disabled={reading}
            />
            <input
              hidden
              ref={fileInput}
              type="file"
              accept={KEY_EXTENSIONS}
              onChange={(event) => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) void readFile(selected);
              }}
            />
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted">.pem, .key, .crt, .pub, .ppk · 64 KiB</span>
              <Button disabled={reading} onClick={() => fileInput.current?.click()}>
                <Icon name="upload" size={14} />
                {t("Tải tệp lên", "Upload file")}
              </Button>
            </div>
          </div>
        )}
        {kind !== "certificate" && (
          <div className="grid gap-3.5 sm:grid-cols-2">
            {!file && (
              <Field
                key={kind}
                label={t("Máy chủ / Endpoint", "Host / Endpoint")}
                name="host"
                defaultValue={secret?.host ?? (database ? serverIp ?? "" : "")}
                placeholder={database ? serverIp ?? undefined : undefined}
                maxLength={200}
                autoComplete="off"
              />
            )}
            {kind !== "api_key" && (
              <Field
                label={t("Cổng", "Port")}
                name="port"
                defaultValue={secret?.port}
                placeholder={database ? t("vd: 5432, 3306, 9030", "e.g. 5432, 3306, 9030") : ssh ? t("vd: 22", "e.g. 22") : undefined}
                maxLength={20}
                className="mono"
              />
            )}
            <Field
              label={kind === "api_key" ? t("Tài khoản / Client ID", "Username / Client ID") : t("Tài khoản", "Username")}
              name="username"
              defaultValue={secret?.username}
              className="mono"
              autoComplete="off"
              maxLength={200}
            />
            {!file && kind !== "other" && (
              <Field {...value} key={kind + "-value"} label={kind === "api_key" ? kinds.api_key : kinds.password} type="password" autoComplete="new-password" />
            )}
          </div>
        )}
        {file && (
          <TextField
            {...value}
            label={ssh ? t("Khóa riêng / Nội dung PEM", "Private key / PEM content") : t("Chứng chỉ / Nội dung PEM", "Certificate / PEM content")}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            rows={9}
            style={{ height: "auto", fontFamily: "var(--font-mono)", fontSize: "12px" }}
            autoComplete="off"
            spellCheck={false}
            disabled={reading}
          />
        )}
        {ssh && (
          <div className="flex flex-col gap-2">
            <Field
              label={t("Passphrase (tùy chọn)", "Passphrase (optional)")}
              type="password"
              name="passphrase"
              autoComplete="new-password"
              hint={clearPassphrase ? undefined : keepHint}
              maxLength={500}
              disabled={clearPassphrase}
            />
            {secret?.has_passphrase && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={clearPassphrase} onChange={(event) => setClearPassphrase(event.target.checked)} />
                {t("Xóa passphrase hiện tại", "Clear current passphrase")}
              </label>
            )}
          </div>
        )}
        {kind === "other" && <TextField {...value} label={t("Giá trị", "Value")} autoComplete="off" spellCheck={false} />}
        <TextField
          label={database ? t("Ghi chú / Quyền hạn", "Note / Permissions") : t("Ghi chú", "Note")}
          name="note"
          defaultValue={secret?.note}
          placeholder={database ? t("vd: read-write, schema owner", "e.g. read-write, schema owner") : undefined}
          maxLength={500}
        />
      </Form>
      {secret && (
        <div className="border-t border-border pt-3.5">
          <ActionButton
            variant="danger"
            ask={t(
              `Xóa ${secret.label}? Không lấy lại được, trừ khi khôi phục từ bản sao lưu.`,
              `Delete ${secret.label}? This cannot be undone unless restored from a backup.`,
            )}
            action={async () => {
              await api("DELETE", `/secrets/${secret.id}?version=${secret.version}`);
              await onDone();
            }}
          >
            {t("Xóa", "Delete")}
          </ActionButton>
        </div>
      )}
    </Dialog>
  );
}

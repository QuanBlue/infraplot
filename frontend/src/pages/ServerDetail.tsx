import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useIssues, useNetworks, usePrefixes, useProjects, useRefresh, useServers } from "../api/queries";
import type { AuditEntry, LinkedServer, ProjectSecurityGroup, ProjectSubnet, RevealedSecret, SecretAccess, SecretInfo, SecretKind, ServerDetail as Detail } from "../api/types";
import { Attachments } from "../components/Attachments";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ReviewButton, ServerStatusLabel, formatStorage, serverRoleIcon, useServer } from "../components/ServerPanel";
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
import { ago, date, dateTime, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { contains } from "../lib/ip";
import { ENVIRONMENTS, issueLabels, secretKinds } from "../lib/labels";
import { useMe } from "../me";

type Tab = "overview" | "network" | "links" | "secrets" | "history";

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
  const tab = (params.get("tab") as Tab | null) ?? "overview";
  const siblings = (servers.data ?? []).filter((server) => server.project_id === query.data?.server.project_id && server.status !== "retired");
  const secrets = canViewSecrets(query.data?.server.project_id);

  if (!query.data) {
    return (
      <Panel>
        <Loaded query={query}>{() => null}</Loaded>
      </Panel>
    );
  }
  const { server, ips } = query.data;
  const releasable = ips.length + (server.elastic_ip ? server.elastic_ip.split(", ").length : 0);
  const editable = canEditServers(server.project_id);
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
          <div className="flex h-12 w-12 flex-none items-center justify-center rounded-[11px] border border-border bg-subtle text-accent">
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
          <div className="flex flex-wrap items-center gap-3 border-t border-border bg-subtle/40 px-5 py-2.5">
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
            items={[
              ["overview", t("Tổng quan", "Overview")],
              ["network", t("Mạng & port", "Network & ports")],
              ["links", t("Phụ thuộc", "Dependencies")],
              ...(secrets ? ([["secrets", t("Đăng nhập", "Credentials")]] as [Tab, string][]) : []),
              ...(editable ? ([["history", t("Lịch sử", "History")]] as [Tab, string][]) : []),
            ]}
          />
        </div>
      </header>

      <div key={tab} className="swap flex flex-col gap-3">
        {tab === "overview" && <OverviewTab detail={query.data} editable={editable} />}
        {tab === "network" && <NetworkTab detail={query.data} />}
        {tab === "links" && <LinksTab detail={query.data} />}
        {tab === "secrets" && secrets && <SecretsTab server={server.id} projectId={server.project_id} />}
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

function OverviewTab({ detail: { server, disks }, editable }: { detail: Detail; editable: boolean }) {
  const t = useT();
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
            <Icon name="cpu" size={15} />
          </div>
          <div className="proj-stat__val mono">{server.cpu ? `${number(server.cpu)} vCPU` : "—"}</div>
          <div className="proj-stat__sub truncate">{server.os || t("Chưa khai báo OS", "OS not set")}</div>
        </div>
        <div className="proj-stat">
          <div className="proj-stat__head">
            <span>RAM</span>
            <Icon name="layers" size={15} />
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
            <Icon name="storage" size={15} />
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
            <Icon name="activity" size={15} />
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
            <Row label="Owner">{server.owner}</Row>
            <Row label="BO">{server.bo}</Row>
            <Row label={t("Ngày thêm", "Added")}>{date(server.created_at)}</Row>
            <Row label={t("Rà soát gần nhất", "Last reviewed")}>{date(server.reviewed_at)}</Row>
            <Row label={t("Hạn rà soát tới", "Next review due")}>
              {reviewOverdue ? <Status tone="warn">{date(server.review_due)}</Status> : date(server.review_due)}
            </Row>
            <Row label={t("Cập nhật", "Updated")}>{dateTime(server.updated_at)}</Row>
          </div>
        </section>
      </div>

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
      {(server.access || server.note) && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {server.access && (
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

/** The Security Groups attached to a server, and their inbound rules. */
function useInboundRules(server: Detail["server"]) {
  const projectSgs = useQuery({
    queryKey: ["project-sgs", server.project_id],
    queryFn: () => api<ProjectSecurityGroup[]>("GET", `/projects/${server.project_id}/security-groups`),
    enabled: (server.security_group_ids?.length ?? 0) > 0,
  });
  const groups = (projectSgs.data ?? []).filter((sg) => (server.security_group_ids ?? []).includes(sg.id));
  const rules = groups.flatMap((sg) => sg.rules.filter((r) => r.direction === "inbound").map((r) => ({ ...r, group: sg.name })));
  return { groups, rules };
}

function NetworkTab({ detail: { server, ips, ports } }: { detail: Detail }) {
  const t = useT();
  const { canViewIpam } = useMe();
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const bandwidth = serverBandwidthLabel(server);
  const { groups: linkedSgs } = useInboundRules(server);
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
  const { groups, rules } = useInboundRules(server);
  return (
    <section className="profile-card">
      <div className="profile-card__head">
        <div className="flex items-center gap-2">
          <h2>{t("Port đang mở (theo Security Group)", "Open ports (from Security Groups)")}</h2>
          <span className="proj-count-pill">{rules.length}</span>
        </div>
      </div>
      <div className="profile-card__body !p-0">
        {rules.length > 0 ? (
          <div className="overflow-x-auto px-4 pb-2">
            <table className="table min-w-[640px]">
              <thead>
                <tr>
                  <th className="w-[14%]">Port</th>
                  <th className="w-[10%]">{t("Giao thức", "Protocol")}</th>
                  <th className="w-[24%]">{t("Cho phép từ", "Allowed from")}</th>
                  <th className="w-[22%]">Security Group</th>
                  <th>{t("Ghi chú", "Note")}</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r, i) => (
                  <tr key={i}>
                    <th className="mono">{r.port || "All"}</th>
                    <td>
                      <span className="tag mono">{r.protocol.toUpperCase()}</span>
                    </td>
                    <td className="mono !whitespace-normal [overflow-wrap:anywhere]">{r.cidr_or_sg}</td>
                    <td className="!whitespace-normal [overflow-wrap:anywhere]">{r.group}</td>
                    <td className="!whitespace-normal [overflow-wrap:anywhere]">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="px-5 py-4 text-[13px] text-muted">
            <p>
              {groups.length
                ? t("Security Group của server chưa có inbound rule.", "The server's Security Groups have no inbound rules.")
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

function SecretsTab({ server, projectId }: { server: string; projectId: string }) {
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
  const [shown, setShown] = useState<{ id: string; value: string; left: number } | null>(null);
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
              "Mật khẩu server chỉ mở được khi tài khoản của bạn có xác thực hai lớp.",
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
                "Mỗi lần hiện mật khẩu đều cần mã hai lớp và được ghi lại, kèm tên bạn và thời gian.",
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
                  <table className="table table--wrap min-w-[600px]">
                    <thead>
                      <tr>
                        <th className="w-[20%]">{t("Tên", "Label")}</th>
                        <th className="w-[18%]">{t("Tài khoản", "Username")}</th>
                        <th>{t("Giá trị", "Value")}</th>
                        <th className="w-[14%]">{t("Đổi lần cuối", "Last changed")}</th>
                        <th className="w-[150px]">
                          <span className="sr-only">{t("Thao tác", "Actions")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {secrets.map((secret) => (
                        <tr key={secret.id}>
                          <th>
                            {secret.label}
                            <br />
                            <span className="font-normal text-muted">{kinds[secret.kind]}</span>
                          </th>
                          <td className="mono">{secret.username}</td>
                          <td className="mono">
                            {shown?.id === secret.id ? (
                              <div className="swap flex flex-col gap-1.5">
                                <span className="break-all whitespace-pre-wrap select-all">{shown.value}</span>
                                <span className="meter" role="timer" aria-label={t(`Ẩn sau ${shown.left} giây`, `Hiding in ${shown.left}s`)}>
                                  <i style={{ width: `${(shown.left / VISIBLE_FOR) * 100}%` }} />
                                </span>
                              </div>
                            ) : (
                              "••••••••••"
                            )}
                          </td>
                          <td>{date(secret.updated_at)}</td>
                          <td>
                            <div className="cluster justify-end">
                              {shown?.id === secret.id ? (
                                <>
                                  <CopyButton small value={shown.value} />
                                  <Button small onClick={() => setShown(null)}>
                                    {t("Ẩn", "Hide")}
                                  </Button>
                                </>
                              ) : (
                                mayView && (
                                  <Button small onClick={() => setRevealing(secret)}>
                                    {t("Hiện", "Reveal")}
                                  </Button>
                                )
                              )}
                              {mayEdit && shown?.id !== secret.id && (
                                <Button small onClick={() => setEditing(secret)}>
                                  {t("Sửa", "Edit")}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-5">
                  <Empty title={t("Chưa lưu thông tin đăng nhập nào", "No credentials saved yet")}>
                    {t("Mật khẩu và khóa SSH được mã hóa trước khi lưu.", "Passwords and SSH keys are encrypted before saving.")}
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
              const { value } = await api<RevealedSecret>("POST", `/secrets/${revealing.id}/reveal`, values);
              setShown({ id: revealing.id, value, left: VISIBLE_FOR });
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

function SecretDialog(props: { path: string; secret: SecretInfo | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { lang, t } = useI18n();
  const kinds = secretKinds(lang);
  const { secret, onDone } = props;
  const [kind, setKind] = useState<SecretKind>(secret?.kind ?? "password");
  const value = {
    label: kind === "other" ? t("Giá trị", "Value") : kinds[kind],
    name: "value",
    required: !secret,
    hint: secret ? t("Để trống nếu không đổi.", "Leave blank to keep unchanged.") : undefined,
  };
  return (
    <Dialog
      title={secret ? t(`Sửa ${secret.label}`, `Edit ${secret.label}`) : t("Thêm thông tin đăng nhập", "Add credential")}
      onClose={props.onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={props.onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          if (secret) {
            await api("PATCH", `/secrets/${secret.id}`, { ...values, value: values.value || null, version: secret.version });
          } else await api("POST", props.path, values);
          toast(t("Đã lưu", "Saved"));
          await onDone();
        }}
      >
        {!secret && (
          <SelectField label={t("Loại", "Type")} name="kind" value={kind} onChange={(event) => setKind(event.target.value as SecretKind)}>
            {Object.entries(kinds).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </SelectField>
        )}
        <Field label={t("Tên", "Label")} name="label" defaultValue={secret?.label} placeholder={t("vd: SSH quản trị", "e.g. Admin SSH")} required maxLength={100} />
        <Field label={t("Tài khoản", "Username")} name="username" defaultValue={secret?.username} className="mono" autoComplete="off" maxLength={200} />
        {kind === "password" ? <Field {...value} type="password" autoComplete="new-password" /> : <TextField {...value} autoComplete="off" spellCheck={false} />}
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

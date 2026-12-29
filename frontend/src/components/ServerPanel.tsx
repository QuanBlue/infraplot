import { ProfileHover } from "./ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../api/client";
import { type Issue, useProjects, useRefresh } from "../api/queries";
import type { ServerDetail, ServerRow } from "../api/types";
import { serverBandwidthLabel } from "../lib/bandwidth";
import { date, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { ENVIRONMENTS, issueLabels, serverStatuses } from "../lib/labels";
import { useMe } from "../me";
import { Icon, type IconName } from "./Icon";
import { ServiceTags } from "./ServiceTagsInput";
import { toast } from "./toast";
import { ActionButton, CopyButton, QuickPanel, Row, Status } from "./ui";

export function serverRoleIcon(role: string): IconName {
  const r = role.toLowerCase();
  if (/firewall|\bfw\b|waf|utm|forti|palo\s*alto|tường lửa/.test(r)) return "firewall";
  if (/monitor|siem|soc|metric|grafana|prom|zabbix|observ|elk|loki|\blog\b|logs/.test(r)) return "monitor";
  if (/security|secops|iam|auth|vault|bastion|jump|bảo mật/.test(r)) return "shield";
  if (/db|database|sql|postgres|mysql|mongo|mariadb|oracle|doris|clickhouse|cơ sở dữ liệu/.test(r)) return "database";
  if (/k8s|kube|cluster|master|worker|node/.test(r)) return "cluster";
  if (/haproxy|nginx|lb|load\s*balanc|proxy|gateway|ingress/.test(r)) return "balance";
  if (/redis|cache|memcache/.test(r)) return "cache";
  if (/kafka|rabbit|queue|mq|broker/.test(r)) return "queue";
  if (/storage|minio|s3|nas|san|ceph|backup|lưu trữ/.test(r)) return "storage";
  if (/gpu|\bai\b|\bml\b|cuda|llm/.test(r)) return "cpu";
  if (/automation|ansible|jenkins|gitlab|runner|\bci\b|\bcd\b|deploy/.test(r)) return "terminal";
  return "server";
}

export function formatStorage(gb: number | null | undefined): string {
  if (!gb || gb <= 0) return "—";
  if (gb >= 1024) return `${(gb / 1024).toFixed(gb % 1024 === 0 ? 0 : 1)} TB`;
  return `${number(gb)} GB`;
}

export function ServerStatusLabel({ server, live }: { server: Pick<ServerRow, "status">; live?: boolean }) {
  const { lang } = useI18n();
  const [name, tone] = serverStatuses(lang)[server.status];
  return (
    <Status tone={tone} live={live}>
      {name}
    </Status>
  );
}

export const useServer = (id: string | undefined) =>
  useQuery({ queryKey: ["servers", id], queryFn: () => api<ServerDetail>("GET", `/servers/${id}`), enabled: !!id });

export function ReviewButton({ server, small }: { server: Pick<ServerRow, "id" | "version">; small?: boolean }) {
  const t = useT();
  const refresh = useRefresh();
  return (
    <ActionButton
      small={small}
      action={async () => {
        await api("POST", `/servers/${server.id}/review`);
        await refresh();
        toast(t("Đã ghi nhận rà soát", "Review recorded"));
      }}
    >
      {t("Đã rà soát", "Mark reviewed")}
    </ActionButton>
  );
}

/** Redesigned quick-inspect drawer beside server lists. */
export function ServerPanel({ server, issues, onClose }: { server: ServerRow; issues: Issue[]; onClose: () => void }) {
  const { lang, t } = useI18n();
  const issueMap = issueLabels(lang);
  const { canEditServers } = useMe();
  const project = useProjects().data?.find((item) => item.id === server.project_id);

  return (
    <QuickPanel
      label={t("Xem nhanh server", "Server quick view")}
      title={server.name}
      status={<ServerStatusLabel server={server} live />}
      onClose={onClose}
      width={360}
    >
      {/* Hero IP & Environment strip */}
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-subtle p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-muted">Primary IP</span>
            <span className="mono text-[16px] font-semibold text-text">{server.primary_ip ?? t("Chưa có IP", "No IP")}</span>
          </div>
          {server.primary_ip && <CopyButton small value={server.primary_ip} />}
        </div>
        {server.vip_ip && (
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
            <div className="min-w-0">
              <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-muted">IP VIP</span>
              <span className="mono text-[13px] font-medium text-text">{server.vip_ip}</span>
            </div>
            <CopyButton small value={server.vip_ip} />
          </div>
        )}
        {server.elastic_ip && (
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
            <div className="min-w-0">
              <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-muted">Elastic IP</span>
              <span className="mono text-[13px] font-medium text-text">{server.elastic_ip}</span>
            </div>
            <CopyButton small value={server.elastic_ip} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="tag">{ENVIRONMENTS[server.environment]}</span>
          <span className="tag inline-flex items-center gap-1">
            <Icon name={serverRoleIcon(server.role)} size={11} />
            {server.role}
          </span>
          {server.vpc_name && (
            <Link className="tag hover:!border-accent hover:!text-accent" to={`/projects/${server.project_id}?tab=network`}>
              {server.vpc_name}
            </Link>
          )}
        </div>
      </div>

      {/* Hardware Bento Mini-Grid */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-border bg-surface px-2.5 py-2">
          <div className="text-[10.5px] font-medium uppercase tracking-wide text-muted">CPU</div>
          <div className="mono mt-0.5 text-[14px] font-semibold tabular-nums">
            {server.cpu ? `${number(server.cpu)} vCPU` : "—"}
          </div>
        </div>
        <div className="rounded-md border border-border bg-surface px-2.5 py-2">
          <div className="text-[10.5px] font-medium uppercase tracking-wide text-muted">RAM</div>
          <div className="mono mt-0.5 text-[14px] font-semibold tabular-nums">
            {server.ram_gb ? `${number(server.ram_gb)} GB` : "—"}
          </div>
        </div>
        <div className="rounded-md border border-border bg-surface px-2.5 py-2">
          <div className="text-[10.5px] font-medium uppercase tracking-wide text-muted">{t("Ổ đĩa", "Disk")}</div>
          <div className="mono mt-0.5 text-[14px] font-semibold tabular-nums">{formatStorage(server.disk_gb)}</div>
        </div>
        <div className="rounded-md border border-border bg-surface px-2.5 py-2">
          <div className="text-[10.5px] font-medium uppercase tracking-wide text-muted">{t("Băng thông", "Bandwidth")}</div>
          <div className="mono mt-0.5 truncate text-[13.5px] font-semibold">{serverBandwidthLabel(server) || "—"}</div>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="notice !flex-col !items-start !gap-1.5">
          {issues.map((issue) => (
            <Status key={issue.issue} tone="warn">
              {issueMap[issue.issue]}
              {issue.issue === "not_reviewed" && t(`, lần cuối ${date(issue.detail)}`, `, last ${date(issue.detail)}`)}
            </Status>
          ))}
          {canEditServers(server.project_id) && (
            <div className="cluster pt-1">
              {issues.some((issue) => issue.issue === "not_reviewed") && <ReviewButton small server={server} />}
              <Link className="btn btn--small" to={`/servers/${server.id}/edit`}>
                {t("Sửa thông tin", "Edit details")}
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Metadata */}
      <div>
        <Row label={t("Dự án", "Project")}>
          <Link className="link font-medium" to={`/projects/${server.project_id}`}>
            {server.project_name}
          </Link>
        </Row>
        <Row label="Owner"><ProfileHover contactId={server.owner_id} projectId={server.project_id} name={server.owner} /></Row>
        <Row label="BO"><ProfileHover contactId={server.bo_id} projectId={server.project_id} name={server.bo} /></Row>
        {server.os && <Row label="OS">{server.os}</Row>}
        {server.services && (
          <Row label={t("Dịch vụ đang chạy", "Running services")}>
            <ServiceTags value={server.services} />
          </Row>
        )}
        {server.vmid && (
          <Row label="VMID" mono>
            {server.vmid}
          </Row>
        )}
        {server.location && <Row label={t("Vị trí", "Location")}>{server.location}</Row>}
      </div>

      {/* Actions */}
      <div className="cluster pt-1">
        <Link className="btn btn--primary flex-1" to={`/servers/${server.id}`}>
          {t("Xem chi tiết", "View details")}
        </Link>
        {canEditServers(server.project_id) && (
          <Link className="btn" to={`/servers/${server.id}/edit`} title={t("Chỉnh sửa", "Edit")}>
            <Icon name="edit" size={14} />
          </Link>
        )}
        {!!project?.maps && (
          <Link className="btn" to={`/projects/${server.project_id}`} title="Server map">
            <Icon name="map" size={14} />
          </Link>
        )}
      </div>
    </QuickPanel>
  );
}

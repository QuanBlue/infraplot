import { useTableOptions } from "../components/TableOptions";
import { useTableQuery, useTableTab } from "../lib/tableQuery";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, upload } from "../api/client";
import { useDomains, useProjects, useRefresh, useServers } from "../api/queries";
import type { Certificate, DomainFile, DomainInput, DomainKind, DomainRow } from "../api/types";
import { Icon } from "../components/Icon";
import { SearchInput } from "../components/SearchInput";
import { toast } from "../components/toast";
import { useKept, useUndoDelete } from "../components/undoDelete";
import {
  ActionButton,
  Button,
  CopyButton,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Form,
  IconButton,
  Loaded,
  Pagination,
  Panel,
  QuickPanel,
  Row,
  SortTh,
  Status,
  TextField,
  usePagination,
  useSort,
} from "../components/ui";
import { date, dateTime, fileSize, formatDigits, formatMoney, matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

const CURRENCIES = [
  { value: "VND", label: "VNĐ" },
  { value: "USD", label: "USD" },
  { value: "EUR", label: "EUR" },
  { value: "JPY", label: "JPY" },
  { value: "SGD", label: "SGD" },
];

const RECORD_EXAMPLES: Record<string, string> = {
  A: "192.0.2.1",
  AAAA: "2001:db8::1",
  CNAME: "origin.example.com",
  MX: "10 mail.example.com",
  TXT: "site-verification=…",
  SRV: "10 5 443 service.example.com",
  NS: "ns1.example.com",
  CAA: '0 issue "example.com"',
  PTR: "host.example.com",
};
const PROVIDERS = [
  "Cloudflare", "AWS Route 53", "Google Cloud DNS", "Azure DNS", "Viettel Cloud", "VNPT",
  "Mắt Bão", "P.A Việt Nam", "GoDaddy", "Namecheap", "Internal DNS", "DigiCert", "Let's Encrypt", "Sectigo",
];

function isCloudflare(provider: string) {
  return provider.toLowerCase().includes("cloudflare");
}

function isCloudflareDomain(item: DomainRow) {
  return item.kind === "domain" && isCloudflare(item.provider);
}

function proxyLabel(proxied: boolean) {
  return proxied ? "Proxied" : "DNS only";
}

const isoToday = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
};

export function daysUntil(isoDate: string | null): number | null {
  if (!isoDate) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d).getTime();
  return Math.round((target - today) / 86_400_000);
}

export function ExpiryBadge({ expiresOn }: { expiresOn: string | null }) {
  const t = useT();
  const days = daysUntil(expiresOn);
  if (days === null) return <span className="text-muted">—</span>;
  if (days < 0) {
    return <Status tone="error">{t(`Quá hạn ${Math.abs(days)} ngày`, `Expired ${Math.abs(days)}d ago`)}</Status>;
  }
  if (days <= 14) {
    return <Status tone="error">{t(`Còn ${days} ngày`, `${days}d left`)}</Status>;
  }
  if (days <= 30) {
    return <Status tone="warn">{t(`Còn ${days} ngày`, `${days}d left`)}</Status>;
  }
  return <Status tone="ok">{date(expiresOn)}</Status>;
}

/** The TLS line in the table: the date in words, so an urgent one does not rely on colour. */
export function CertExpiry({ until }: { until: string }) {
  const t = useT();
  const days = daysUntil(until) ?? 0;
  if (days < 0) return <strong className="text-error">{t(`Hết hạn ${date(until)}`, `Expired ${date(until)}`)}</strong>;
  if (days <= 30) {
    return <strong className={days <= 14 ? "text-error" : "text-warn"}>{t(`Còn ${days} ngày`, `${days}d left`)}</strong>;
  }
  return <>{date(until)}</>;
}

export function intervalLabel(seconds: number, t: (vi: string, en: string) => string) {
  const [count, vi, en] = seconds % 86400 === 0 ? [seconds / 86400, "ngày", "day"]
    : seconds % 3600 === 0 ? [seconds / 3600, "giờ", "hour"]
      : [Math.round(seconds / 60), "phút", "min"];
  return t(`${count} ${vi}`, `${count} ${en}${en !== "min" && count > 1 ? "s" : ""}`);
}

const KIND_LABELS: Record<DomainKind, [string, string]> = {
  domain: ["Tên miền", "Domain"],
  ssl: ["Chứng chỉ SSL", "SSL Cert"],
  license: ["Bản quyền", "License"],
};

const SORT_KEYS = ["name", "project", "record_type", "target", "provider", "proxied", "zero_trust", "note", "expires_on"] as const;
type SortKey = (typeof SORT_KEYS)[number];

function domainAddress(item: Pick<DomainRow, "kind" | "name" | "port" | "path">) {
  if (item.kind !== "domain") return item.name;
  return `${item.name}${item.port ? `:${item.port}` : ""}${item.path || ""}`;
}

function sortValue(item: DomainRow, key: SortKey) {
  switch (key) {
    case "name":
      return domainAddress(item);
    case "target":
      return item.target || item.server;
    case "proxied":
      return item.kind === "domain" ? item.proxied : null;
    case "zero_trust":
      return isCloudflareDomain(item) ? item.zero_trust : null;
    default:
      return item[key];
  }
}

/** Also shown inside a project. `/domains?open=<id>` opens one record: the search palette, the work list, mail
 * and webhooks link to it. In a project the parameter is `domains.open`, next to the page's own ones. */
export function Domains({ projectId }: { projectId?: string } = {}) {
  const t = useT();
  const { can, canEditServers } = useMe();
  const [scope] = useProjectScope();
  const effectiveScope = projectId ?? scope;
  const embedded = !!projectId;
  const domains = useDomains();
  const { refetch } = domains;
  const active = domains.data?.some(item => item.monitoring && !item.paused);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refetch();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [active, refetch]);
  const [params, navigate] = useSearchParams();
  const [urlTab] = useTableTab<DomainKind>("domains.tab", ["domain", "ssl", "license"]);
  const state = useTableQuery("domains.", { q: null }, SORT_KEYS);
  const query = state.values.q;
  const openKey = embedded ? "domains.open" : "open";
  const openId = params.get(openKey) ?? "";
  const selected = (openId && domains.data?.find((d) => d.id === openId && (!effectiveScope || d.project_id === effectiveScope))) || null;
  // An open record decides the tab, and shows even when the search or page leaves it out of the table.
  const tab = selected?.kind ?? urlTab;
  const go = (changes: Record<string, string>, replace: boolean) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    navigate(next, { replace });
  };
  const tabParam = (kind: DomainKind) => ({ "domains.tab": kind === "domain" ? "" : kind });
  const select = (id: string) => go({ [openKey]: id, ...tabParam(tab) }, true);
  // The list may be older than the link. Ask the server once before saying there is no such record.
  const missing = !!openId && !!domains.data && !selected;
  const [checked, setChecked] = useState("");
  useEffect(() => {
    if (!missing || checked === openId) return;
    void refetch({ cancelRefetch: false }).then((result) => {
      if (result.isSuccess) setChecked(openId);
    });
  }, [missing, checked, openId, refetch]);
  const [editing, setEditing] = useState<DomainRow | null | "new">(null);

  const canCreate = can("projects.edit") || canEditServers(effectiveScope || undefined);

  const categories = [
    ["domain", "globe", t("Tên miền", "Domains")],
    ["ssl", "lock", t("Chứng chỉ SSL", "SSL Certs")],
    ["license", "key", t("Bản quyền", "Licenses")],
  ] as const;
  const rows = useMemo(() => {
    const all = (domains.data ?? []).filter((item) => {
      if (effectiveScope && item.project_id !== effectiveScope) return false;
      return !query.trim() || matches(
        query,
        item.name,
        domainAddress(item),
        item.path,
        item.port ? String(item.port) : null,
        item.project,
        item.project_name,
        item.server,
        item.target,
        item.provider,
        item.note,
        item.record_type,
        item.kind === "domain" ? proxyLabel(item.proxied) : null,
        item.zero_trust && isCloudflareDomain(item) ? "zero trust zerotrust" : null,
      );
    });
    return {
      domain: all.filter((item) => item.kind === "domain"),
      ssl: all.filter((item) => item.kind === "ssl"),
      license: all.filter((item) => item.kind === "license"),
    };
  }, [domains.data, effectiveScope, query]);
  const filtered = rows[tab];
  const isDomainTab = tab === "domain";
  const { sorted, sort, toggle: toggleSort } = useSort(filtered, sortValue, null, state.control);
  const paged = usePagination(sorted, 25, state.pagination);
  const targetLabel = isDomainTab ? t("Trỏ tới / Giá trị", "Target / Value") : t("Server / Trỏ tới", "Target / Server");
  const options = useTableOptions(embedded ? "project-domains" : "domains", {
    expires_on: t("Hết hạn", "Expires"),
    ...(embedded ? {} : { project: t("Dự án", "Project") }),
    ...(isDomainTab ? { record_type: t("Bản ghi", "Record") } : {}),
    target: targetLabel, provider: t("Nhà cung cấp", "Provider"),
    ...(isDomainTab ? { proxied: "Proxy", zero_trust: "Zero Trust" } : {}),
    note: t("Ghi chú", "Note"),
  }, state);

  const content = (
    <div className="flex min-h-0 min-w-0 flex-1 items-stretch gap-3">
      <Panel className="panel--fill min-w-0 flex-1">
        <div className="cluster">
          <div className="min-w-0 flex-[1_1_240px]">
            {embedded ? (
              <h2>{t(KIND_LABELS[tab][0], tab === "domain" ? "Domains" : tab === "ssl" ? "SSL Certificates" : "Licenses")}</h2>
            ) : (
              <h1>{t("Tên miền, SSL & Bản quyền", "Domains, SSL & Licenses")}</h1>
            )}
            {!selected && (
              <p className="text-muted">
                {t("Theo dõi tên miền, cổng dịch vụ, ngày hết hạn và kho chứng chỉ (Cert Vault) mã hóa.", "Track domains, service ports, expiration dates, and encrypted certificate files.")}
              </p>
            )}
          </div>
          <a
            className="btn"
            href={`/api/v1/domains/export?${new URLSearchParams({ ...(effectiveScope ? { project_id: effectiveScope } : {}), kind: tab }).toString()}`}
            download="domains-ssl-licenses.xlsx"
          >
            <Icon name="download" size={14} />
            {t("Xuất Excel", "Export Excel")}
          </a>
          {canCreate && (
            <Button variant="primary" onClick={() => setEditing("new")}>
              <Icon name="plus" size={14} />
              {t("Thêm mới", "Add record")}
            </Button>
          )}
        </div>

        <div className="cluster">
          <SearchInput
            className="!w-[340px] max-w-full"
            aria-label={t("Tìm bản ghi", "Search records")}
            placeholder={
              embedded
                ? t("Tìm tên miền, port, DNS, proxy, ghi chú…", "Search domain, port, DNS, proxy, note…")
                : t("Tìm tên miền, port, dự án, nhà cung cấp, ghi chú…", "Search domain, port, project, provider, note…")
            }
            value={query}
            onSearch={(q) => state.update({ q })}
          />
          {query && (
            <button type="button" className="link" onClick={() => state.update({ q: "" })}>
              {t("Xóa lọc", "Clear")}
            </button>
          )}
          <span className="flex-1" />
          <span className="text-[12.5px] text-muted">{t(`${filtered.length} bản ghi`, `${filtered.length} records`)}</span>
          {options.menu}
        </div>

        {missing && checked === openId && (
          <div className="cluster" role="status">
            <span>{t("Bản ghi này không tồn tại, hoặc bạn không có quyền xem.", "This record doesn't exist, or you don't have access to it.")}</span>
            <button type="button" className="link" onClick={() => select("")}>{t("Đóng", "Close")}</button>
          </div>
        )}

        <Loaded query={domains} skeleton="table">
          {() =>
            filtered.length ? (
              <>
                <div className="table-scroll scroll-hover max-[860px]:max-h-[65dvh] max-[860px]:flex-auto max-[860px]:overflow-auto">
                  <table
                    style={options.style}
                    className={`table ${isDomainTab ? (embedded ? "min-w-[1024px]" : "min-w-[1124px]") : (embedded ? "min-w-[844px]" : "min-w-[954px]")}${options.className}`}
                  >
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className={`col-flex ${isDomainTab ? (embedded ? "w-[29%]" : "w-[26%]") : "w-[28%]"}`}>
                          {isDomainTab ? t("Tên miền", "Domain") : t("Tên chứng chỉ / Bản quyền", "Name")}
                        </SortTh>
                        {options.show("expires_on") && <SortTh col="expires_on" sort={sort} onSort={toggleSort} className="w-[164px]">{t("Hết hạn", "Expires")}</SortTh>}
                        {options.show("project") && (
                          <SortTh col="project" sort={sort} onSort={toggleSort} className="w-[106px]">{t("Dự án", "Project")}</SortTh>
                        )}
                        {options.show("record_type") && (
                          <SortTh col="record_type" sort={sort} onSort={toggleSort} className="w-[84px]">
                            {t("Bản ghi", "Record")}
                          </SortTh>
                        )}
                        {options.show("target") && <SortTh col="target" sort={sort} onSort={toggleSort} className="col-flex w-[148px]">{targetLabel}</SortTh>}
                        {options.show("provider") && <SortTh col="provider" sort={sort} onSort={toggleSort} className="w-[112px]">
                          {t("Nhà cung cấp", "Provider")}
                        </SortTh>}
                        {options.show("proxied") && <SortTh col="proxied" sort={sort} onSort={toggleSort} className="w-[116px]">Proxy</SortTh>}
                        {options.show("zero_trust") && <SortTh col="zero_trust" sort={sort} onSort={toggleSort} className="w-[96px]">Zero Trust</SortTh>}
                        {options.show("note") && <SortTh col="note" sort={sort} onSort={toggleSort} className="col-flex">
                          {t("Ghi chú", "Note")}
                        </SortTh>}
                      </tr>
                    </thead>
                    <tbody>
                      {paged.items.map((item) => (
                        <tr
                          key={item.id}
                          data-href=""
                          className={item.id === selected?.id ? "is-selected" : ""}
                          onClick={() => select(item.id)}
                        >
                          <th className="mono font-medium" title={domainAddress(item)}>
                            {item.name}
                            {isDomainTab && item.port && <span className="font-normal text-muted">:{item.port}</span>}
                            {isDomainTab && item.path && <span className="font-normal text-accent">{item.path}</span>}
                            {item.kind !== "license" && (item.monitoring || item.cert_until) && <small className="block truncate text-muted">
                              TLS {item.monitoring && (item.paused ? t("Tạm dừng", "Paused") : item.healthy == null ? t("Chờ", "Pending") : item.healthy ? "↑ OK" : t("↓ Lỗi", "↓ Down"))} {item.cert_until && <CertExpiry until={item.cert_until} />}
                            </small>}
                          </th>
                          {options.show("expires_on") && <td>
                            <ExpiryBadge expiresOn={item.expires_on} />
                          </td>}
                          {options.show("project") && (
                            <td>
                              {item.project_id ? (
                                <Link className="link" to={`/projects/${item.project_id}`} onClick={(e) => e.stopPropagation()}>
                                  {item.project}
                                </Link>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          )}
                          {options.show("record_type") && (
                            <td>
                              {item.record_type ? (
                                <span className="tag mono font-semibold">{item.record_type}</span>
                              ) : <span className="text-muted">—</span>}
                            </td>
                          )}
                          {options.show("target") && <td className="mono text-muted" title={item.target || item.server || undefined}>{item.target || item.server || "—"}</td>}
                          {options.show("provider") && <td title={item.provider}>{item.provider || "—"}</td>}
                          {options.show("proxied") && (
                            <td>
                              <span
                                className={`tag gap-1 rounded-full ${item.proxied ? "border-warn/35 bg-warn/12 font-medium text-warn" : "text-muted"}`}
                                title={item.proxied ? t("Đi qua Proxy (Cloudflare / CDN)", "Proxied (Cloudflare / CDN)") : t("Chỉ phân giải DNS (không qua Proxy)", "DNS only (direct)")}
                              >
                                <Icon name={item.proxied ? "cloud" : "globe"} size={12} />
                                {proxyLabel(item.proxied)}
                              </span>
                            </td>
                          )}
                          {options.show("zero_trust") && (
                            <td>
                              {item.zero_trust && isCloudflareDomain(item) ? (
                                <span
                                  className="tag gap-1 rounded-full border-accent/25 bg-accent-soft font-medium text-accent"
                                  title="Cloudflare Zero Trust"
                                >
                                  <Icon name="shield" size={12} />
                                  {t("Bật", "On")}
                                </span>
                              ) : <span className="text-muted">—</span>}
                            </td>
                          )}
                          {options.show("note") && <td className="text-muted" title={item.note || undefined}>
                            <span className="block truncate">{item.note || "—"}</span>
                          </td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination
                  page={paged.page}
                  pages={paged.pages}
                  pageSize={paged.pageSize}
                  total={paged.total}
                  start={paged.start}
                  end={paged.end}
                  onPage={paged.setPage}
                  onPageSize={paged.setPageSize}
                  unit={t("bản ghi", "records")}
                />
              </>
            ) : query.trim() ? (
              <Empty title={t("Không có bản ghi phù hợp", "No matching records")} />
            ) : (
              <Empty title={t("Chưa có tên miền / SSL / bản quyền nào", "No domains, SSL certs, or licenses yet")}>
                <span>{t("Thêm bản ghi để theo dõi ngày hết hạn và lưu trữ file chứng chỉ an toàn.", "Add records to track expiry dates and keep encrypted certificate backups.")}</span>
              </Empty>
            )
          }
        </Loaded>
      </Panel>

      {selected && (
        <div className="contents max-[1181px]:fixed max-[1181px]:inset-0 max-[1181px]:z-15 max-[1181px]:flex">
          <DomainDetailPanel
            item={selected}
            onClose={() => select("")}
            onEdit={() => setEditing(selected)}
          />
        </div>
      )}

      {editing && (
        <DomainDialog
          record={editing === "new" ? null : editing}
          defaultKind={tab}
          fixedProjectId={effectiveScope || undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:grid md:grid-cols-[214px_minmax(0,1fr)]">
      <nav className="subnav self-start max-w-full" aria-label={t("Phân loại", "Category")}>
        <div className="subnav-group">
          <div className="subnav-group__label">{t("Phân loại", "Category")}</div>
          {categories.map(([key, icon, label]) => (
            <button
              key={key}
              type="button"
              aria-current={tab === key ? "page" : undefined}
              className={`subnav-item ${tab === key ? "is-active" : ""}`}
              onClick={() => go({ ...tabParam(key), "domains.page": "", [openKey]: "" }, key === tab)}
            >
              <Icon name={icon} size={15} />
              <span className="min-w-0 flex-1 truncate whitespace-nowrap">{label}</span>
              <span className="subnav-item__count">{rows[key].length}</span>
            </button>
          ))}
        </div>
      </nav>
      {content}
    </div>
  );
}

export function DomainDetailPanel({
  item,
  onClose,
  onEdit,
}: {
  item: DomainRow;
  onClose: () => void;
  onEdit: () => void;
}) {
  const t = useT();
  const { can, canEditServers, canAccessDomainFiles } = useMe();
  const canFiles = canAccessDomainFiles(item.project_id);
  const remove = useUndoDelete();
  const editable = item.project_id
    ? canEditServers(item.project_id) || can("projects.edit")
    : can("servers.edit") || can("projects.edit");

  const address = domainAddress(item);
  return (
    <QuickPanel
      label={address}
      title={address}
      status={<ExpiryBadge expiresOn={item.expires_on} />}
      onClose={onClose}
      width={380}
    >
      <div className="cluster justify-between">
        <span className="tag">{t(KIND_LABELS[item.kind][0], KIND_LABELS[item.kind][1])}</span>
        <div className="cluster">
          <CopyButton small value={address} />
          {editable && (
            <Button small onClick={onEdit}>
              <Icon name="edit" size={13} />
              {t("Sửa", "Edit")}
            </Button>
          )}
          {editable && (
            <ActionButton
              small
              variant="danger"
              aria-label={t(`Xóa ${item.name}`, `Delete ${item.name}`)}
              ask={item.file_count > 0 ? t(`Xóa "${item.name}" cùng toàn bộ file cert đính kèm?`, `Delete "${item.name}" and all attached cert files?`) : undefined}
              action={async () => {
                remove({ id: item.id, path: `/domains/${item.id}`, name: item.name });
                onClose();
              }}
            >
              <Icon name="trash" size={13} />
            </ActionButton>
          )}
        </div>
      </div>

      <div>
        {item.project_id && (
          <Row label={t("Dự án", "Project")}>
            <Link className="link" to={`/projects/${item.project_id}`}>
              {item.project_name || item.project}
            </Link>
          </Row>
        )}
        {item.server_id && (
          <Row label="Server">
            <Link className="link" to={`/servers/${item.server_id}`}>
              {item.server}
            </Link>
          </Row>
        )}
        {item.kind === "domain" && item.port && (
          <Row label="Port" mono>{item.port}</Row>
        )}
        {item.kind === "domain" && item.path && (
          <Row label="Subpath" mono>{item.path}</Row>
        )}
        {item.kind === "domain" && (
          <Row label={t("Loại bản ghi", "Record type")} mono>{item.record_type || "—"}</Row>
        )}
        {item.target && (
          <Row label={t("Trỏ tới / Giá trị", "Target / Value")} mono>
            {item.target}
          </Row>
        )}
        <Row label={item.kind === "domain" ? t("Nhà cung cấp DNS", "DNS Provider") : t("Nhà cung cấp / CA", "Provider / CA")}>
          {item.provider || "—"}
        </Row>
        {item.kind === "domain" && (
          <Row label="Proxy">
            <span className={`tag gap-1 rounded-full ${item.proxied ? "border-warn/35 bg-warn/12 font-medium text-warn" : "text-muted"}`}>
              <Icon name={item.proxied ? "cloud" : "globe"} size={12} />
              {proxyLabel(item.proxied)}
            </span>
          </Row>
        )}
        {isCloudflareDomain(item) && <Row label="Zero Trust">{item.zero_trust ? t("Có", "Yes") : t("Không", "No")}</Row>}
        <Row label={t("Ngày hết hạn", "Expires on")}>{item.expires_on ? date(item.expires_on) : "—"}</Row>
        <Row label={t("Tự gia hạn", "Auto-renew")}>{item.auto_renew ? t("Có", "Yes") : t("Không", "No")}</Row>
        {item.cost !== null && <Row label={t("Chi phí", "Cost")}>{formatMoney(item.cost, item.currency)}</Row>}
        {item.note && <Row label={t("Ghi chú", "Note")}>{item.note}</Row>}
      </div>

      {item.kind !== "license" && <TlsPanel item={item} editable={editable} canFiles={canFiles} />}
      {canFiles && <DomainCertVault host={item.kind === "license" ? undefined : item.name} domainId={item.id} editable={canFiles} />}
    </QuickPanel>
  );
}

type Beat = { checked_at: string; reason: number; ok: boolean; latency: number };
type Monitor = {
  enabled: boolean; paused: boolean; threshold: number; interval_seconds: number;
  port: number | null; allow_untrusted: boolean; healthy: boolean | null;
  live: Certificate | null; uptime: [number | null, number | null]; beats: Beat[];
  events?: { id: string; occurred_at: string; event: number; reason: number | null; since: string | null }[];
};

export function coversHost(cert: Pick<Certificate, "sans" | "cn">, host: string) {
  const name = host.toLowerCase().replace(/\.$/, "");
  return (cert.sans.length ? cert.sans : [cert.cn ?? ""]).some((san) => {
    const pattern = san.toLowerCase().replace(/\.$/, "");
    return pattern === name || (pattern.startsWith("*.") && name.includes(".") &&
      name.slice(name.indexOf(".")) === pattern.slice(1));
  });
}

function useReasons() {
  const t = useT();
  return [t("Hoạt động", "Up"), t("Hết hạn", "Expired"), t("Chưa hiệu lực", "Not yet valid"),
    t("Sai tên miền", "Hostname mismatch"), t("CA không tin cậy", "Untrusted issuer"),
    t("Lỗi kết nối", "Connection failed"), t("Quá thời gian", "Timeout"), t("Lỗi DNS", "DNS failure"),
    t("Lỗi TLS", "TLS failure"), t("Địa chỉ bị chặn", "Blocked address")];
}

export function Heartbeats({ beats }: { beats: Beat[] }) {
  const t = useT();
  const [selected, setSelected] = useState<string | null>(null);
  const reasons = useReasons();
  const label = (b: Beat) => [
    new Date(b.checked_at).toLocaleString(), b.latency + " ms",
    b.ok && b.reason === 4 ? t("Hoạt động (đã chấp nhận CA)", "Up (issuer accepted)") : reasons[b.reason],
  ].join(" · ");
  if (!beats.length) return <small>{t("Chưa có dữ liệu", "Not enough data")}</small>;
  const current = beats.find(b => b.checked_at === selected) ?? beats[0]!;
  return <>
    <div className="flex h-6 items-end gap-px" onPointerLeave={() => setSelected(null)}>
      {beats.slice().reverse().map(b => <button key={b.checked_at} type="button" aria-label={label(b)} title={label(b)}
        className="flex h-full min-w-0 max-w-2 flex-1 items-end" onClick={() => setSelected(b.checked_at)}
        onPointerEnter={() => setSelected(b.checked_at)} onFocus={() => setSelected(b.checked_at)} onBlur={() => setSelected(null)}>
        <span className={`w-full rounded-sm ${b.ok ? "h-full bg-ok" : "h-3 bg-error"}`} />
      </button>)}
    </div>
    <small>{current === beats[0] && t("Lần cuối · ", "Last check · ")}{label(current)}</small>
  </>;
}

export function TlsPanel({ item, editable, canFiles }: { item: DomainRow; editable: boolean; canFiles: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const reasons = useReasons();
  const path = `/domains/${item.id}`;
  const query = useQuery({
    queryKey: ["tls", item.id],
    queryFn: () => api<Monitor>("GET", path + "/monitor"),
    enabled: item.monitoring != null,
    refetchInterval: item.monitoring && !item.paused ? 10000 : false,
  });
  const files = useKept(useQuery({ queryKey: ["domain-files", item.id], queryFn: () => api<DomainFile[]>("GET", path + "/files"), enabled: canFiles }));
  const m: Monitor | undefined = item.monitoring == null && !query.data ? {
    enabled: false, paused: false, port: null, threshold: 3, interval_seconds: 300,
    allow_untrusted: false, healthy: null, live: null, uptime: [null, null], beats: [],
  } : query.data;
  if (!m) return query.isError ? <small>{t("Không tải được TLS", "Could not load TLS")}</small> : null;
  // The server decides which certificate counts. Here it only gets its details.
  const source = item.cert_source;
  const file = canFiles && files.data?.flatMap(f => f.certificate ?? [])
    .sort((a, b) => Date.parse(b.not_after) - Date.parse(a.not_after))[0];
  const cert = source === "file" ? file : source ? m.live : null;
  const expiry = item.cert_until ?? (item.kind === "ssl" ? item.expires_on : null);
  const sourceLabel = source === "live" ? t("Trực tiếp", "Live") : source === "file" ? t("Tệp", "File")
    : source === "stale" ? t("Lần đọc cuối", "Last reading") : canFiles ? t("Thủ công", "Manual") : t("Bản ghi", "Record");
  const save = async (settings?: Partial<Monitor>) => {
    try {
      if (settings) {
        const { enabled, paused, port, interval_seconds, threshold, allow_untrusted } = m;
        await api("PUT", path + "/monitor", { enabled, paused, port, interval_seconds, threshold, allow_untrusted, ...settings });
      } else {
        await api("POST", path + "/check");
        toast(t("Đã xếp lịch kiểm tra", "Check queued"));
      }
      await Promise.all([query.refetch(), client.invalidateQueries({ queryKey: ["domains"] })]);
    } catch (e) { toast(e instanceof Error ? e.message : t("Lỗi TLS", "TLS error")); }
  };
  const percent = (n: number | null) => n == null ? t("Chưa có dữ liệu", "Not enough data") : (100*n).toFixed(2) + "%";
  return <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3 text-[13px] [overflow-wrap:anywhere]">
    <div className="cluster justify-between"><h3>TLS · {!m.enabled ? t("Tắt", "Off") : m.paused ? t("Tạm dừng", "Paused") :
      m.healthy == null ? t("Đang chờ", "Pending") : m.healthy ? t("Hoạt động", "Up") : t("Gián đoạn", "Down")}</h3>
      {editable && <Button small onClick={() => save({ enabled: !m.enabled, paused: false })}>{m.enabled ? t("Tắt", "Disable") : t("Bật", "Enable")}</Button>}
    </div>
    {expiry && <div>TLS · {sourceLabel} · {date(expiry)} · {daysUntil(expiry)} {t("ngày", "days")}</div>}
    {cert && <small>{t("Cấp bởi", "Issuer")} · {cert.issuer}</small>}
    {source === "live" && m.live && file && m.live.fingerprint !== file.fingerprint && <small>{t("Chứng chỉ trực tiếp khác tệp đã lưu. CDN như Cloudflare có thể dùng chứng chỉ riêng.", "The live certificate differs from the saved file. A CDN such as Cloudflare may use its own edge certificate.")}</small>}
    {m.enabled && <>
      <Heartbeats beats={m.beats} />
      <div>{t("Khả dụng", "Uptime")} · 24h {percent(m.uptime[0])} / 30d {percent(m.uptime[1])}</div>
      {editable && <div className="cluster">
        <Button small onClick={() => save({ paused: !m.paused })}>{m.paused ? t("Tiếp tục", "Resume") : t("Tạm dừng", "Pause")}</Button>
        {!m.paused && <Button small onClick={() => save()}>{t("Kiểm tra ngay", "Check now")}</Button>}
      </div>}
    </>}
    {!!m.events?.length && <details><summary className="cursor-pointer">{t("Lịch sử TLS", "TLS history")}</summary>
      <ul className="mt-1 grid gap-1 text-xs">
        {m.events.map(e => <li key={e.id}>{dateTime(e.occurred_at)} · {e.event === 1
          ? `${t("Gián đoạn", "Down")}${e.reason ? `: ${reasons[e.reason]}` : ""}`
          : e.event === 2 ? `${t("Hoạt động lại", "Recovered")}${e.since ? ` (${t("gián đoạn từ", "down since")} ${dateTime(e.since)})` : ""}`
            : t("Chứng chỉ đã thay đổi", "Certificate changed")}</li>)}
      </ul>
    </details>}
    {editable && <details><summary className="cursor-pointer">{t("Cấu hình TLS", "TLS settings")}</summary>
      <form key={[m.interval_seconds,m.port,m.threshold,m.allow_untrusted].join()} className="mt-2 grid gap-2" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void save({ interval_seconds: Number(data.get("interval")), threshold: Number(data.get("threshold")),
          port: Number(data.get("port")) || null, allow_untrusted: data.has("allow") });
      }}>
        <label>{t("Chu kỳ", "Interval")}<select className="input" name="interval" defaultValue={m.interval_seconds}>
          {Array.from(new Set([60,300,900,3600,21600,86400,m.interval_seconds])).map(n => <option key={n} value={n}>{intervalLabel(n, t)}</option>)}
        </select></label>
        <label>{t("Số lần lỗi liên tiếp", "Consecutive failures")}<input className="input" type="number" name="threshold" min={1} max={10} required defaultValue={m.threshold} /></label>
        <label>{t("Cổng", "Port")}<input className="input" type="number" name="port" min={1} max={65535} placeholder={String(item.port || 443)} defaultValue={m.port ?? ""} /></label>
        <label><input type="checkbox" name="allow" defaultChecked={m.allow_untrusted} /> {t("Chấp nhận CA không tin cậy", "Accept untrusted issuer")}</label>
        <Button small type="submit">{t("Lưu cấu hình", "Save settings")}</Button>
      </form>
    </details>}
  </section>;
}

async function uploadDomainFiles(domainId: string, files: File[]) {
  const failed: string[] = [];
  for (const file of files) {
    try {
      if (file.size > MAX_FILE || !file.size) {
        failed.push(file.name);
        continue;
      }
      await upload(`/domains/${domainId}/files?name=${encodeURIComponent(file.name)}`, file);
    } catch {
      failed.push(file.name);
    }
  }
  return failed;
}

export function DomainCertVault({ domainId, editable, host }: { domainId: string; editable: boolean; host?: string }) {
  const t = useT();
  const refresh = useRefresh();
  const remove = useUndoDelete();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const files = useKept(useQuery({
    queryKey: ["domain-files", domainId],
    queryFn: () => api<DomainFile[]>("GET", `/domains/${domainId}/files`),
  }));

  const handleUpload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    try {
      const failed = await uploadDomainFiles(domainId, Array.from(list));
      await refresh();
      toast(failed.length
        ? t(`Không tải được ${failed.join(", ")} (tối đa 5 MB mỗi tệp)`, `Upload failed for ${failed.join(", ")} (5 MB per file maximum)`)
        : t("Đã mã hóa & lưu file chứng chỉ", "Encrypted & stored certificate files"));
    } catch (err) {
      toast(err instanceof Error ? err.message : t("Lỗi tải file", "Upload failed"));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-3">
      <div className="cluster">
        <div className="flex flex-1 items-center gap-1.5">
          <Icon name="lock" size={14} className="text-accent" />
          <h3>{t("Kho lưu trữ Cert (Mã hóa)", "Encrypted Cert Vault")}</h3>
        </div>
        {editable && (
          <>
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              accept={FILE_TYPES}
              onChange={(e) => void handleUpload(e.target.files)}
            />
            <Button small disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={13} />
              {uploading ? t("Đang tải…", "Uploading…") : t("Tải file lên", "Upload")}
            </Button>
          </>
        )}
      </div>

      {files.data && files.data.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {files.data.map((file) => (
            <div key={file.id} className="flex items-center gap-2 rounded-md border border-border bg-subtle px-2.5 py-2">
              <Icon name={file.kind === "key" ? "key" : "lock"} size={14} className={file.kind === "key" ? "text-warn" : "text-muted"} />
              <div className="min-w-0 flex-1">
                <div className="mono truncate text-[12.5px] font-medium" title={file.name}>
                  {file.name}
                </div>
                <div className="text-[11px] text-muted">
                  {file.kind.toUpperCase()} · {fileSize(file.size)} · {date(file.created_at)}
                </div>
                {file.certificate ? <div className="text-xs [overflow-wrap:anywhere]">
                  <ExpiryBadge expiresOn={file.certificate.not_after.slice(0,10)} />
                  <div>{file.certificate.issuer}</div>
                  <div>{file.certificate.sans.join(", ") || file.certificate.cn}</div>
                  {host && !coversHost(file.certificate, host) && <strong className="text-warn">{t("Không khớp tên miền", "Hostname mismatch")}</strong>}
                </div> : <small>{t("Không đọc được hạn chứng chỉ. Cần chứng chỉ PEM hoặc DER.", "Expiry unavailable. A PEM or DER leaf certificate is required.")}</small>}
              </div>
              {editable && (
                <>
                  <a
                    className="btn btn--small btn--icon"
                    href={`/api/v1/domain-files/${file.id}`}
                    download={file.name}
                    title={t("Tải về (giải mã)", "Download (decrypted)")}
                    aria-label={t("Tải về", "Download")}
                  >
                    <Icon name="download" size={13} />
                  </a>
                  <IconButton
                    small
                    label={t("Xóa file", "Delete file")}
                    onClick={() => remove({ id: file.id, path: `/domain-files/${file.id}`, name: file.name })}
                  >
                    <Icon name="trash" size={13} />
                  </IconButton>
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-muted">
          {t("Chưa có file .crt, .pem, .key, .pfx nào được lưu. Tải lên để dự phòng an toàn.", "No .crt, .pem, .key, or .pfx files stored yet. Upload to keep an encrypted backup.")}
        </p>
      )}
    </div>
  );
}

const FILE_TYPES = ".crt,.cer,.pem,.key,.pfx,.p12,.ca-bundle,.csr,.der,.jks,.lic,.license,.txt,.zip";
const MAX_FILE = 5 * 1024 * 1024;

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-3.5">
      <h3 className="!text-[12px] font-semibold text-muted">{title}</h3>
      {children}
    </section>
  );
}

/** The input keeps the files, so the form reads them from there. This only lists them and takes drops. */
function FilePicker({ label, hint, input }: { label: string; hint: string; input: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const put = (next: File[]) => {
    const list = new DataTransfer();
    for (const file of next) list.items.add(file);
    input.current!.files = list.files;
    // Tells the dialog there is something to lose, as choosing files does.
    input.current!.dispatchEvent(new Event("change", { bubbles: true }));
  };
  return (
    <div className="form-field">
      <span className="form-label">{label}</span>
      <label
        className={`relative flex min-h-[76px] cursor-pointer items-center gap-3 rounded-lg border border-dashed px-3.5 py-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${over ? "border-accent bg-accent-soft" : "border-border-strong bg-subtle hover:border-accent"}`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          put([...files, ...event.dataTransfer.files]);
        }}
      >
        <Icon name="upload" size={18} className="flex-none text-muted" />
        <span className="min-w-0 text-[13px]">
          <span className="block font-medium">{t("Kéo tệp vào đây hoặc bấm để chọn", "Drop files here or click to choose")}</span>
          <span className="block text-[12px] font-normal text-muted">{hint}</span>
        </span>
        <input
          ref={input}
          type="file"
          multiple
          accept={FILE_TYPES}
          aria-label={label}
          className="sr-only"
          onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
        />
      </label>
      {files.map((file, index) => (
        <div key={`${file.name}-${index}`} className="flex items-center gap-2 text-[13px]">
          <Icon name="lock" size={13} className="flex-none text-muted" />
          <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
          <span className={`flex-none text-[12px] ${file.size > MAX_FILE ? "text-error" : "text-muted"}`}>
            {file.size > MAX_FILE ? t("Quá 5 MB, sẽ không tải lên", "Over 5 MB, will not upload") : fileSize(file.size)}
          </span>
          <IconButton label={t(`Bỏ ${file.name}`, `Remove ${file.name}`)} onClick={() => put(files.filter((_, at) => at !== index))}>
            <Icon name="close" size={13} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

export function DomainDialog({
  record,
  defaultKind = "domain",
  fixedProjectId,
  onClose,
}: {
  record: DomainRow | null;
  defaultKind?: DomainKind;
  fixedProjectId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const projects = useProjects();
  const servers = useServers();

  const [kind, setKind] = useState<DomainKind>(record?.kind ?? defaultKind);
  const { can, canEditServers, canAccessDomainFiles } = useMe();
  const attachments = useRef<HTMLInputElement>(null);
  const canEditShared = can("servers.edit") || can("projects.edit");
  const [projectId, setProjectId] = useState<string>(fixedProjectId ?? record?.project_id ?? "");
  const [serverId, setServerId] = useState<string>(record?.server_id ?? "");
  const [recordType, setRecordType] = useState(record?.record_type ?? "");
  const [provider, setProvider] = useState(record?.provider ?? "");
  const [proxied, setProxied] = useState(record?.proxied ?? false);
  const [zeroTrust, setZeroTrust] = useState(record?.zero_trust ?? false);
  const [autoRenew, setAutoRenew] = useState<boolean>(record?.auto_renew ?? false);
  const [costText, setCostText] = useState(record?.cost != null ? formatDigits(String(record.cost)) : "");
  const [currency, setCurrency] = useState(record?.currency || "VND");
  const [expires, setExpires] = useState(record?.expires_on ?? "");
  const left = daysUntil(expires || null);
  const addYear = () => {
    const [y, m, d] = (expires || isoToday()).split("-");
    // 29 February has no match in the next year.
    setExpires(`${String(Number(y) + 1).padStart(4, "0")}-${m}-${m === "02" && d === "29" ? "28" : d}`);
  };

  const projectServers = (servers.data ?? []).filter((s) => !projectId || s.project_id === projectId);
  const cloudflareDomain = kind === "domain" && isCloudflare(provider);
  const canFiles = canAccessDomainFiles(projectId || null);

  return (
    <Dialog
      title={record ? t(`Sửa ${record.name}`, `Edit ${record.name}`)
        : kind === "domain" ? t("Thêm tên miền", "Add domain")
          : kind === "ssl" ? t("Thêm chứng chỉ SSL", "Add SSL certificate") : t("Thêm bản quyền", "Add license")}
      wide
      draft={[kind, expires]}
      onClose={onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          if (!canEditShared && !projectId) throw new Error(t("Hãy chọn dự án.", "Select a project."));
          const text = (k: string) => values[k]?.trim() ?? "";
          const digits = costText.replace(/\D/g, "");
          const rawPort = text("port");
          const parsedPort = kind === "domain" && rawPort ? Number(rawPort) : null;
          if (parsedPort !== null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
            throw new Error(t("Cổng phải nằm trong khoảng 1–65535.", "Port must be between 1 and 65535."));
          }
          const body: DomainInput = {
            kind,
            name: text("name"),
            project_id: projectId || null,
            server_id: serverId || null,
            record_type: kind === "domain" ? recordType : "",
            proxied: kind === "domain" && proxied,
            zero_trust: cloudflareDomain && zeroTrust,
            port: parsedPort,
            path: kind === "domain" ? text("path") : "",
            target: text("target"),
            provider: provider.trim(),
            expires_on: text("expires_on") || null,
            auto_renew: autoRenew,
            cost: digits ? Number(digits) : null,
            currency,
            note: text("note"),
          };
          const pending = Array.from(attachments.current?.files ?? []);
          const saved = record
            ? await api<DomainRow>("PATCH", `/domains/${record.id}`, { ...body, version: record.version })
            : await api<DomainRow>("POST", "/domains", body);
          const failed = pending.length ? await uploadDomainFiles(saved.id, pending) : [];
          await refresh();
          toast(failed.length ? t(`Đã lưu bản ghi. Không tải được ${failed.join(", ")}`, `Record saved. Upload failed for ${failed.join(", ")}`) : t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div role="radiogroup" aria-label={t("Loại", "Type")} className="grid grid-cols-3 gap-1 rounded-[10px] bg-subtle p-1">
          {([
            ["domain", "globe", t("Tên miền", "Domain")],
            ["ssl", "lock", t("Chứng chỉ SSL", "SSL certificate")],
            ["license", "key", t("Bản quyền", "License")],
          ] as const).map(([value, icon, label]) => (
            <label
              key={value}
              className="relative flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-transparent px-2 py-1.5 text-center text-[13px] font-medium text-muted hover:text-text has-[:checked]:border-border has-[:checked]:bg-surface has-[:checked]:text-text has-[:checked]:shadow-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
            >
              <input type="radio" name="kind" data-filter value={value} checked={kind === value} onChange={() => setKind(value)} className="sr-only" />
              <Icon name={icon} size={15} className="flex-none max-[480px]:hidden" />
              {label}
            </label>
          ))}
        </div>

        <div className={kind === "domain" ? "grid grid-cols-[minmax(0,1fr)_110px_180px] gap-3 max-[640px]:grid-cols-[110px_minmax(0,1fr)] max-[640px]:[&>:first-child]:col-span-2" : "grid"}>
          <Field
            label={kind === "domain" ? t("Tên miền", "Domain name") : kind === "ssl" ? t("Tên chứng chỉ", "Certificate name") : t("Tên bản quyền", "License name")}
            name="name"
            className={kind === "license" ? "" : "mono"}
            defaultValue={record?.name}
            placeholder={kind === "license" ? "VMware vSphere Enterprise" : kind === "ssl" ? "*.company.vn" : "api.company.vn"}
            required
            autoFocus
            data-autofocus
          />
          {kind === "domain" && (
            <>
              <Field
                label={t("Cổng", "Port")}
                name="port"
                type="number"
                min={1}
                max={65535}
                className="mono"
                defaultValue={record?.port ?? ""}
                placeholder="443"
              />
              <Field
                label={t("Đường dẫn con", "Subpath")}
                name="path"
                className="mono"
                defaultValue={record?.path ?? ""}
                placeholder="/api/v1"
              />
            </>
          )}
        </div>
        <div className="form-grid">
          {!fixedProjectId && (
            <div className="form-field">
              <label htmlFor="domain-project">{t("Dự án", "Project")}</label>
              <Dropdown
                id="domain-project"
                value={projectId}
                options={[
                  { value: "", label: canEditShared ? t("Dùng chung", "Shared") : t("Chọn dự án", "Select project") },
                  ...(projects.data ?? [])
                    .filter((p) => (canEditShared || canEditServers(p.id)) && (!p.archived || p.id === record?.project_id))
                    .map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` })),
                ]}
                onChange={(next) => {
                  setProjectId(next);
                  setServerId("");
                }}
              />
            </div>
          )}
          <div className="form-field">
            <label htmlFor="domain-server">{t("Server gắn kèm", "Linked server")}</label>
            <Dropdown
              id="domain-server"
              value={serverId}
              options={[
                { value: "", label: t("Không chọn", "None") },
                ...projectServers.map((s) => ({
                  value: s.id,
                  label: `${s.name}${s.primary_ip ? ` (${s.primary_ip})` : ""}`,
                })),
              ]}
              onChange={setServerId}
            />
          </div>
        </div>

        <FormSection title={kind === "domain" ? "DNS" : t("Nguồn cấp", "Issued by")}>
          <div className={`grid gap-3 max-[640px]:grid-cols-1 ${kind === "domain" ? "grid-cols-[130px_minmax(0,1fr)_minmax(0,1fr)]" : "grid-cols-2"}`}>
            {kind === "domain" && (
              <div className="form-field">
                <label htmlFor="domain-record-type">{t("Loại bản ghi", "Record type")}</label>
                <Dropdown
                  id="domain-record-type"
                  value={recordType}
                  options={[
                    { value: "", label: t("Không chọn", "None") },
                    ...Object.keys(RECORD_EXAMPLES).map((value) => ({ value, label: value })),
                  ]}
                  onChange={setRecordType}
                />
              </div>
            )}
            <Field
              label={t("Trỏ tới / Giá trị", "Target / Value")}
              name="target"
              className="mono"
              defaultValue={record?.target}
              placeholder={kind === "domain" && recordType ? RECORD_EXAMPLES[recordType] : "10.20.20.100"}
            />
            <Field
              label={kind === "domain" ? t("Nhà cung cấp DNS", "DNS provider") : t("Nhà cung cấp / CA", "Provider / CA")}
              name="provider"
              list="domain-providers"
              value={provider}
              onChange={(event) => {
                const next = event.target.value;
                setProvider(next);
                if (!isCloudflare(next)) setZeroTrust(false);
              }}
              placeholder={kind === "domain" ? "Cloudflare, AWS Route 53…" : "DigiCert, Sectigo…"}
            />
            <datalist id="domain-providers">
              {PROVIDERS.map((name) => <option key={name} value={name} />)}
            </datalist>
          </div>
          {kind === "domain" && (
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" className="checkbox" checked={proxied} onChange={(e) => setProxied(e.target.checked)} />
                <span>{t("Đi qua Proxy (Cloudflare / CDN)", "Proxied (Cloudflare / CDN)")}</span>
              </label>
              {cloudflareDomain && (
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" className="checkbox" checked={zeroTrust} onChange={(e) => setZeroTrust(e.target.checked)} />
                  <span>{t("Đã qua Cloudflare Zero Trust", "Behind Cloudflare Zero Trust")}</span>
                </label>
              )}
            </div>
          )}
        </FormSection>

        <FormSection title={t("Hạn và gia hạn", "Expiry and renewal")}>
          <div className="form-grid">
            <div className="form-field">
              <Field label={t("Ngày hết hạn", "Expiration date")} name="expires_on" type="date" value={expires} onChange={(event) => setExpires(event.target.value)} />
              <div className="flex items-center gap-2 text-[12px]">
                {left !== null && (
                  <span className={left < 0 ? "text-error" : left <= 30 ? "text-warn" : "text-muted"}>
                    {left < 0 ? t(`Đã hết hạn ${-left} ngày`, `Expired ${-left} days ago`) : left === 0 ? t("Hết hạn hôm nay", "Expires today") : t(`Còn ${left} ngày`, `${left} days left`)}
                  </span>
                )}
                <button type="button" className="link" onClick={addYear}>{t("+1 năm", "+1 year")}</button>
              </div>
            </div>
            <div className="form-field">
              <label htmlFor="domain-cost">{t("Chi phí gia hạn", "Renewal cost")}</label>
              <div className="flex items-center gap-2">
                <input
                  id="domain-cost"
                  type="text"
                  inputMode="numeric"
                  className="input mono min-w-0 flex-1"
                  placeholder="1.500.000"
                  value={costText}
                  onChange={(event) => setCostText(formatDigits(event.target.value))}
                />
                <Dropdown className="!w-[92px] flex-none" value={currency} options={CURRENCIES} onChange={setCurrency} />
              </div>
              <label className="mt-1 flex cursor-pointer items-center gap-2 text-[13px]">
                <input type="checkbox" className="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
                <span>{t("Tự động gia hạn", "Auto-renew enabled")}</span>
              </label>
            </div>
          </div>
        </FormSection>

        <FormSection title={canFiles ? t("Tệp và ghi chú", "Files and notes") : t("Ghi chú", "Notes")}>
          <div className={canFiles ? "form-grid" : "grid"}>
            {canFiles && (
              <FilePicker
                input={attachments}
                label={kind === "license" ? t("Tệp bản quyền", "License files") : t("Tệp chứng chỉ", "Certificate files")}
                hint={kind === "license"
                  ? t("Được mã hóa, tối đa 5 MB mỗi tệp", "Encrypted, up to 5 MB each")
                  : t("Được mã hóa, tối đa 5 MB mỗi tệp. Tự đọc hạn từ PEM hoặc DER.", "Encrypted, up to 5 MB each. Expiry is read from PEM or DER.")}
              />
            )}
            <TextField
              label={t("Ghi chú", "Notes")}
              name="note"
              rows={3}
              defaultValue={record?.note}
              placeholder={kind === "domain" ? t("vd: Web CMS nội bộ, Cổng API mobile…", "e.g. Internal CMS web, Mobile API gateway…") : undefined}
            />
          </div>
        </FormSection>
      </Form>
    </Dialog>
  );
}

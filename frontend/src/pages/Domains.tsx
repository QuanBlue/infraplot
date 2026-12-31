import { behindProxy, expiryDate, expiryIcon } from "../lib/monitor";
import { useTableOptions } from "../components/TableOptions";
import { useTableQuery, useTableTab } from "../lib/tableQuery";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, upload } from "../api/client";
import { useDomains, useProjects, useRefresh, useServers } from "../api/queries";
import type { DomainFile, DomainInput, DomainKind, DomainRow, Scheme } from "../api/types";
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
import { date, fileSize, formatDigits, formatMoney, matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { daysUntil } from "../lib/worklist";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { coversHost, HealthCell, healthRank, MonitorPanel, startMonitor } from "./DomainMonitor";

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

function ProxyStatus({ proxied }: { proxied: boolean }) {
  const t = useT();
  const label = proxied ? t("Đi qua Proxy (Cloudflare / CDN)", "Proxied (Cloudflare / CDN)")
    : t("Chỉ phân giải DNS (không qua Proxy)", "DNS only (direct)");
  return <span role="img" aria-label={label} title={label} className="inline-flex items-center gap-1.5 align-middle">
    <Icon name="cloud" className={proxied ? "fill-current text-orange-600" : "text-muted"} />
    <span className={proxied ? undefined : "text-muted"}>{proxied ? t("Qua Proxy", "Proxied") : t("Chỉ DNS", "DNS only")}</span>
  </span>;
}

function ZeroTrustStatus({ enabled }: { enabled: boolean }) {
  const t = useT();
  const label = t("Đã bật Cloudflare Zero Trust", "Cloudflare Zero Trust is on");
  return enabled ? (
    <span role="img" aria-label={label} title={label} className="inline-flex items-center gap-1.5 rounded-sm bg-indigo-700 px-1.5 py-0.5 text-xs font-medium text-white align-middle">
      <Icon name="shield" size={12} />
      {t("Bật", "On")}
    </span>
  ) : <span className="text-muted">—</span>;
}

function ProtocolIcon({ protocol }: { protocol: Scheme }) {
  const t = useT();
  const http = protocol === "http";
  const label = http ? t("HTTP, không mã hóa", "HTTP, not encrypted") : "HTTPS";
  return <span role="img" aria-label={label} title={label}
    className={`inline-grid size-4 shrink-0 place-items-center align-middle ${http ? "text-warn" : "text-muted"}`}>
    <Icon name={http ? "warning" : "lock"} size={14} />
  </span>;
}

const isoToday = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
};

export function ExpiryBadge({ expiresOn, license, plain }: { expiresOn: string | null; license?: boolean; plain?: boolean }) {
  const t = useT();
  const days = daysUntil(expiresOn ?? "");
  if (days === null) return <span className="text-muted">—</span>;
  const tone = days <= 14 ? "error" : days <= 30 ? "warn" : "ok";
  const text = days < 0 ? t(`Quá hạn ${-days} ngày`, `Expired ${-days}d ago`)
    : days <= 30 ? t(`Còn ${days} ngày`, `${days}d left`) : date(expiresOn);
  // Tables use the colour alone, so a long column stays easy to scan.
  if (plain) return <span className={`font-medium ${tone === "error" ? "text-error" : tone === "warn" ? "text-warn" : "text-ok"}`}>{text}</span>;
  return <Status tone={tone} icon={expiryIcon(days, license)}>{text}</Status>;
}

/** The date that counts for a record. A proxied domain without one says so, instead of showing the proxy's. */
export function RecordExpiry({ item }: { item: DomainRow }) {
  const t = useT();
  const expires = expiryDate(item);
  if (!expires && behindProxy(item) && item.protocol !== "http") {
    return <span className="text-muted" title={t("Chưa đọc được cert trên server gốc. Cert của proxy không được tính.", "The origin server's certificate has not been read. The proxy's certificate is not counted.")}>{t("Chưa rõ", "Unknown")}</span>;
  }
  return <ExpiryBadge expiresOn={expires} plain />;
}

const KIND_LABELS: Record<DomainKind, [string, string]> = {
  domain: ["Tên miền", "Domain"],
  ssl: ["Chứng chỉ SSL", "SSL Cert"],
  license: ["Bản quyền", "License"],
};

const SORT_KEYS = ["name", "status", "project", "record_type", "target", "provider", "proxied", "zero_trust", "note", "expires_on"] as const;
type SortKey = (typeof SORT_KEYS)[number];

function domainHost(item: Pick<DomainRow, "kind" | "name" | "port" | "path">) {
  if (item.kind !== "domain") return item.name;
  return `${item.name}${item.port ? `:${item.port}` : ""}${item.path || ""}`;
}

function domainAddress(item: DomainRow) {
  return item.kind === "domain" ? `${item.protocol ?? "https"}://${domainHost(item)}` : item.name;
}

/** The address to open in a browser; a wildcard record names no single site. */
function siteUrl(item: DomainRow) {
  return item.kind === "domain" && !item.name.startsWith("*.") ? domainAddress(item) : null;
}

function OpenSite({ item, className }: { item: DomainRow; className: string }) {
  const t = useT();
  const url = siteUrl(item);
  if (!url) return null;
  return (
    <a
      className={className}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t(`Mở ${url} trong tab mới`, `Open ${url} in a new tab`)}
      title={t("Mở trang web", "Open website")}
      onClick={(event) => event.stopPropagation()}
    >
      <Icon name="externalLink" size={13} />
    </a>
  );
}

const DEFAULT_PORT: Record<Scheme, string> = { https: "443", http: "80" };

function splitDomainUrl(value: string) {
  // Keep an explicit default port, and let the same host and path checks used
  // for separate fields validate the result.
  const match = /^(https?):\/\/([^\s/:?#@]+)(?::(\d+))?(\/.*)?$/i.exec(value.trim());
  if (!match) return null;
  const [, scheme, name, port, path] = match;
  const protocol = scheme!.toLowerCase() === "http" ? "http" : "https";
  return { protocol, name: name!, port, path: path === "/" ? undefined : path } as const;
}

function sortValue(item: DomainRow, key: SortKey) {
  switch (key) {
    case "name":
      return domainHost(item);
    case "expires_on":
      return expiryDate(item);
    case "status":
      return healthRank(item);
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
  const state = useTableQuery("domains.", { q: null, expiry: ["expired", "soon", "valid", "unknown"] }, SORT_KEYS);
  const { q: query, expiry } = state.values;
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
      if (expiry) {
        const days = daysUntil(expiryDate(item) ?? "");
        const bucket = days == null ? "unknown" : days < 0 ? "expired" : days <= 30 ? "soon" : "valid";
        if (bucket !== expiry) return false;
      }
      return !query.trim() || matches(
        query,
        item.name,
        expiryDate(item),
        date(expiryDate(item)),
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
        item.kind === "domain" ? (item.proxied ? "Proxied Qua Proxy" : "DNS only Chỉ DNS") : null,
        item.zero_trust && isCloudflareDomain(item) ? "zero trust zerotrust" : null,
      );
    });
    return {
      domain: all.filter((item) => item.kind === "domain"),
      ssl: all.filter((item) => item.kind === "ssl"),
      license: all.filter((item) => item.kind === "license"),
    };
  }, [domains.data, effectiveScope, query, expiry]);
  const filtered = rows[tab];
  const isDomainTab = tab === "domain";
  const sortControl = isDomainTab && state.control.sort?.key === "provider" ? { ...state.control, sort: null } : state.control;
  const { sorted, sort, toggle: toggleSort } = useSort(filtered, sortValue, null, sortControl);
  const paged = usePagination(sorted, 25, state.pagination);
  const targetLabel = isDomainTab ? t("Trỏ tới / Giá trị", "Target / Value") : t("Server / Trỏ tới", "Target / Server");
  const expiryLabel = tab === "license" ? t("Hết hạn", "Expires") : t("Hạn SSL", "SSL expiry");
  const noteColumn = isDomainTab ? "domain_note" : "note";
  const options = useTableOptions(embedded ? "project-domains" : "domains", {
    expires_on: expiryLabel,
    ...(tab === "license" ? {} : { status: t("Trạng thái", "Status") }),
    ...(embedded ? {} : { project: t("Dự án", "Project") }),
    ...(isDomainTab ? { record_type: t("Bản ghi", "Record") } : {}),
    target: targetLabel,
    ...(isDomainTab ? {} : { provider: t("Nhà cung cấp", "Provider") }),
    ...(isDomainTab ? { proxied: "Proxy", zero_trust: "Zero Trust" } : {}),
    [noteColumn]: t("Ghi chú", "Note"),
  }, state, undefined, ["record_type", "domain_note"]);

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
          <select className="input !w-auto max-w-full" aria-label={expiryLabel} data-filter value={expiry}
            onChange={(event) => state.update({ expiry: event.target.value })}>
            <option value="">{t("Tất cả thời hạn", "All expiry dates")}</option>
            <option value="expired">{t("Đã hết hạn", "Expired")}</option>
            <option value="soon">{t("Hết hạn trong 30 ngày", "Expires within 30 days")}</option>
            <option value="valid">{t("Còn trên 30 ngày", "Over 30 days left")}</option>
            <option value="unknown">{t("Chưa có ngày", "Unknown date")}</option>
          </select>
          {(query || expiry) && (
            <button type="button" className="link" onClick={() => state.update({ q: "", expiry: "" })}>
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
                <div className="table-scroll @container max-[860px]:max-h-[65dvh] max-[860px]:flex-auto max-[860px]:overflow-auto">
                  <table
                    style={options.style}
                    className={`table max-sm:[&_td]:!px-1 max-sm:[&_th]:!px-1 max-sm:[&_td]:!text-[12px] ${isDomainTab ? `[--column-room:137px] max-[1560px]:[--column-room:128px] ${embedded ? "min-w-[1064px]" : "min-w-[1244px]"}` : embedded ? "min-w-[964px]" : "min-w-[1074px]"}${options.className}`}
                  >
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className={`col-flex ${isDomainTab ? "" : "w-[28%] max-[1180px]:!w-[185px] max-sm:!w-[110px]"}`}>
                          {isDomainTab ? t("Tên miền", "Domain") : t("Tên chứng chỉ / Bản quyền", "Name")}
                        </SortTh>
                        {options.show("expires_on") && <SortTh col="expires_on" sort={sort} onSort={toggleSort} className="w-[136px] max-sm:!w-[120px]">{expiryLabel}</SortTh>}
                        {options.show("status") && <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[166px] max-[1560px]:!w-[102px]">{t("Trạng thái", "Status")}</SortTh>}
                        {options.show("project") && (
                          <SortTh col="project" sort={sort} onSort={toggleSort} className={isDomainTab ? "w-[11%] @min-[1200px]:w-[20%]" : "w-[106px]"}>{t("Dự án", "Project")}</SortTh>
                        )}
                        {options.show("record_type") && (
                          <SortTh col="record_type" sort={sort} onSort={toggleSort} className="w-[84px]">
                            {t("Bản ghi", "Record")}
                          </SortTh>
                        )}
                        {options.show("target") && <SortTh col="target" sort={sort} onSort={toggleSort} className={isDomainTab ? "w-[132px]" : "col-flex w-[148px]"}>{targetLabel}</SortTh>}
                        {options.show("provider") && <SortTh col="provider" sort={sort} onSort={toggleSort} className="w-[112px]">
                          {t("Nhà cung cấp", "Provider")}
                        </SortTh>}
                        {options.show("proxied") && <SortTh col="proxied" sort={sort} onSort={toggleSort} className="w-[104px]">Proxy</SortTh>}
                        {options.show("zero_trust") && <SortTh col="zero_trust" sort={sort} onSort={toggleSort} className="w-[106px]">Zero Trust</SortTh>}
                        {options.show(noteColumn) && <SortTh col="note" sort={sort} onSort={toggleSort} className={isDomainTab ? "w-[154px]" : "col-flex"}>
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
                          <th className="mono font-medium max-sm:!whitespace-normal max-sm:![overflow-wrap:anywhere] max-sm:!text-[11px]" title={domainAddress(item)}>
                            {isDomainTab ? <span className="flex items-center gap-1.5">
                              <ProtocolIcon protocol={item.protocol} />
                              <span className="min-w-0 max-sm:whitespace-normal sm:truncate">
                                {item.name}
                                {item.port && <span className="font-normal text-muted">:{item.port}</span>}
                                {item.path && <span className="font-normal text-accent">{item.path}</span>}
                              </span>
                              <OpenSite item={item} className="ml-auto grid size-6 flex-none place-items-center rounded text-muted hover:text-accent" />
                            </span> : item.name}
                          </th>
                          {options.show("expires_on") && <td>
                            <span className="flex items-center">
                              <RecordExpiry item={item} />
                            </span>
                          </td>}
                          {options.show("status") && <td><HealthCell item={item} /></td>}
                          {options.show("project") && (
                            <td>
                              {item.project_id ? (
                                <Link className="link" title={item.project_name || item.project || undefined} to={`/projects/${item.project_id}`} onClick={(e) => e.stopPropagation()}>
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
                            <td><ProxyStatus proxied={item.proxied} /></td>
                          )}
                          {options.show("zero_trust") && (
                            <td><ZeroTrustStatus enabled={item.zero_trust && isCloudflareDomain(item)} /></td>
                          )}
                          {options.show(noteColumn) && <td className="text-muted" title={item.note || undefined}>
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
            ) : query.trim() || expiry ? (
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
        <div className="contents max-[1181px]:fixed max-[1181px]:inset-0 max-[1181px]:z-35 max-[1181px]:flex">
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
      label={domainHost(item)}
      title={item.kind === "domain" ? <span className="flex items-start gap-1.5">
        <span className="mt-1 inline-flex"><ProtocolIcon protocol={item.protocol} /></span>
        <span className="min-w-0">{domainHost(item)}<span className="ml-1 inline-flex align-middle"><CopyButton small value={address} /></span></span>
      </span> : domainHost(item)}
      status={
        <>
          <span className="tag">{t(KIND_LABELS[item.kind][0], KIND_LABELS[item.kind][1])}</span>
          {expiryDate(item) && <ExpiryBadge expiresOn={expiryDate(item)} license={item.kind === "license"} />}
        </>
      }
      actions={
        <>
          <OpenSite item={item} className="btn btn--small" />
          {editable && (
            <Button small aria-label={t(`Sửa ${item.name}`, `Edit ${item.name}`)} title={t("Sửa", "Edit")} onClick={onEdit}>
              <Icon name="edit" size={13} />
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
        </>
      }
      onClose={onClose}
      width={380}
    >
      {item.kind !== "license" && <MonitorPanel item={item} editable={editable} canFiles={canFiles} />}
      <div className={item.kind !== "license" ? "border-t border-border pt-3" : undefined}>
        {siteUrl(item) && (
          <Row label={t("Trang web", "Website")} mono>
            <a className="link" href={address} target="_blank" rel="noopener noreferrer">{address}</a>
          </Row>
        )}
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
          <Row label="Proxy"><ProxyStatus proxied={item.proxied} /></Row>
        )}
        {isCloudflareDomain(item) && <Row label="Zero Trust"><ZeroTrustStatus enabled={item.zero_trust} /></Row>}
        {item.kind !== "domain" && <>
          <Row label={t("Ngày hết hạn", "Expires on")}>{item.expires_on ? date(item.expires_on) : "—"}</Row>
          <Row label={t("Tự gia hạn", "Auto-renew")}>{item.auto_renew ? t("Có", "Yes") : t("Không", "No")}</Row>
          {item.cost !== null && <Row label={t("Chi phí", "Cost")}>{formatMoney(item.cost, item.currency)}</Row>}
        </>}
        {item.note && <Row label={t("Ghi chú", "Note")}>{item.note}</Row>}
      </div>

      {canFiles && <DomainCertVault host={item.kind === "license" ? undefined : item.name} domainId={item.id} editable={canFiles} />}
    </QuickPanel>
  );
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
        className={`relative flex min-h-[76px] cursor-pointer items-center gap-3 rounded-md border border-dashed px-3.5 py-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${over ? "border-accent bg-accent-soft" : "border-border-strong bg-subtle hover:border-accent"}`}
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
  const [watch, setWatch] = useState<"" | "tls" | "http">("");
  const [name, setName] = useState(record?.name ?? "");
  const [protocol, setProtocol] = useState<Scheme>(record?.protocol ?? "https");
  const [port, setPort] = useState(record?.port?.toString() ?? "");
  const [path, setPath] = useState(record?.path ?? "");
  const applyUrl = (url: NonNullable<ReturnType<typeof splitDomainUrl>>) => {
    setName(url.name);
    setProtocol(url.protocol);
    if (url.port !== undefined) setPort(url.port);
    if (url.path !== undefined) setPath(url.path);
  };
  const changeProtocol = (next: Scheme) => {
    if (port === "" || Number(port) === Number(DEFAULT_PORT[protocol])) setPort(DEFAULT_PORT[next]);
    setProtocol(next);
  };
  const left = daysUntil(expires);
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
      draft={[kind, expires, watch, name, protocol, port, path]}
      onClose={onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          if (!canEditShared && !projectId) throw new Error(t("Hãy chọn dự án.", "Select a project."));
          const text = (k: string) => values[k]?.trim() ?? "";
          const digits = costText.replace(/\D/g, "");
          const url = kind === "domain" ? splitDomainUrl(text("name")) : null;
          const rawPort = url?.port ?? text("port");
          const parsedPort = kind === "domain" && rawPort ? Number(rawPort) : null;
          if (parsedPort !== null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
            throw new Error(t("Cổng phải nằm trong khoảng 1–65535.", "Port must be between 1 and 65535."));
          }
          const body: DomainInput = {
            kind,
            name: url?.name ?? text("name"),
            project_id: projectId || null,
            server_id: serverId || null,
            record_type: kind === "domain" ? recordType : "",
            proxied: kind === "domain" && proxied,
            zero_trust: cloudflareDomain && zeroTrust,
            protocol: kind === "domain" ? url?.protocol ?? protocol : undefined,
            port: parsedPort,
            path: kind === "domain" ? url?.path ?? text("path") : "",
            target: text("target"),
            provider: provider.trim(),
            expires_on: kind === "domain" ? record?.expires_on ?? null : expires || null,
            auto_renew: kind === "domain" ? record?.auto_renew ?? false : autoRenew,
            cost: kind === "domain" ? record?.cost ?? null : digits ? Number(digits) : null,
            currency: kind === "domain" ? record?.currency ?? currency : currency,
            note: text("note"),
          };
          const pending = Array.from(attachments.current?.files ?? []);
          const saved = record
            ? await api<DomainRow>("PATCH", `/domains/${record.id}`, { ...body, version: record.version })
            : await api<DomainRow>("POST", "/domains", body);
          const failed = pending.length ? await uploadDomainFiles(saved.id, pending) : [];
          // The record is saved by now, so a failure here must not look like a failed save.
          const unwatched = kind !== "license" && !!watch && await startMonitor(saved.id, watch, body.protocol ?? "https").then(() => false, () => true);
          await refresh();
          if (unwatched) toast(t(`Đã lưu ${body.name}. Chưa bật được giám sát, hãy bật trong chi tiết.`, `Saved ${body.name}. Monitoring could not be turned on, use the details panel.`));
          else toast(failed.length ? t(`Đã lưu bản ghi. Không tải được ${failed.join(", ")}`, `Record saved. Upload failed for ${failed.join(", ")}`) : t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div role="radiogroup" aria-label={t("Loại", "Type")} className="grid grid-cols-3 gap-1 rounded-lg bg-subtle p-1">
          {([
            ["domain", "globe", t("Tên miền", "Domain")],
            ["ssl", "lock", t("Chứng chỉ SSL", "SSL certificate")],
            ["license", "key", t("Bản quyền", "License")],
          ] as const).map(([value, icon, label]) => (
            <label
              key={value}
              className="relative flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-center text-[13px] font-medium text-muted hover:text-text has-[:checked]:border-border has-[:checked]:bg-surface has-[:checked]:text-text has-[:checked]:shadow-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
            >
              <input type="radio" name="kind" data-filter value={value} checked={kind === value} onChange={() => setKind(value)} className="sr-only" />
              <Icon name={icon} size={15} className="flex-none max-[480px]:hidden" />
              {label}
            </label>
          ))}
        </div>

        <div className={kind === "domain" ? "grid grid-cols-[96px_minmax(0,1fr)_82px_135px] gap-3 max-[640px]:grid-cols-[96px_minmax(0,1fr)]" : "grid"}>
          {kind === "domain" && (
            <div className="form-field">
              <label htmlFor="domain-protocol">{t("Giao thức", "Protocol")}</label>
              <select id="domain-protocol" className="input mono" name="protocol" value={protocol} onChange={(e) => changeProtocol(e.target.value as Scheme)}>
                <option value="https">HTTPS</option>
                <option value="http">HTTP</option>
              </select>
            </div>
          )}
          <Field
            label={kind === "domain" ? t("Tên miền", "Domain name") : kind === "ssl" ? t("Tên chứng chỉ", "Certificate name") : t("Tên bản quyền", "License name")}
            name="name"
            className={kind === "license" ? "" : "mono"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "license" ? "VMware vSphere Enterprise" : kind === "ssl" ? "*.company.vn" : "api.company.vn"}
            required
            autoFocus
            data-autofocus
            onBlur={(e) => {
              const url = kind === "domain" && splitDomainUrl(e.currentTarget.value);
              if (url) applyUrl(url);
            }}
            onPaste={(e) => {
              const url = kind === "domain" && splitDomainUrl(e.clipboardData.getData("text"));
              if (url) {
                e.preventDefault();
                applyUrl(url);
              }
            }}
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
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={DEFAULT_PORT[protocol]}
              />
              <Field
                label={t("Đường dẫn con", "Subpath")}
                name="path"
                className="mono"
                value={path}
                onChange={(e) => setPath(e.target.value)}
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

        {kind === "domain" ? (
          !record && <p className="text-muted">{t("Hạn SSL được đọc tự động khi bật giám sát hoặc tải chứng chỉ lên.", "SSL expiry is read automatically when you enable monitoring or upload a certificate.")}</p>
        ) : (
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
        )}

        {kind !== "license" && record?.monitoring == null && (
          <div role="radiogroup" aria-label={t("Theo dõi", "Watch")} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3.5 text-[13px]">
            <b className="text-[12px] font-semibold text-muted">{t("Theo dõi", "Watch")}</b>
            {([["", t("Không", "Off")], ["tls", "TLS"], ["http", t("Trang web", "Website")]] as const).map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-1.5">
                <input type="radio" name="watch" data-filter value={value} checked={watch === value} onChange={() => setWatch(value)} className="checkbox" />
                {label}
              </label>
            ))}
            {kind === "domain" && protocol === "http" && (
              <small className="w-full text-muted">{t("Hãy chọn Trang web để kiểm tra HTTP. TLS cần máy chủ hỗ trợ HTTPS trên cổng đã chọn.", "Choose Website to check HTTP. TLS requires an HTTPS-capable server on the selected port.")}</small>
            )}
          </div>
        )}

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

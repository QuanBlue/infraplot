import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { useDomains, useProjects, useRefresh, useServers } from "../api/queries";
import type { DomainFile, DomainInput, DomainKind, DomainRow } from "../api/types";
import { Icon } from "../components/Icon";
import { toast } from "../components/toast";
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

const KIND_LABELS: Record<DomainKind, [string, string]> = {
  domain: ["Tên miền", "Domain"],
  ssl: ["Chứng chỉ SSL", "SSL Cert"],
  license: ["Bản quyền", "License"],
};

type SortKey = "name" | "project" | "record_type" | "target" | "provider" | "proxied" | "zero_trust" | "note" | "expires_on" | "file_count";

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

export function Domains({ projectId }: { projectId?: string } = {}) {
  const t = useT();
  const { can, canEditServers } = useMe();
  const [scope] = useProjectScope();
  const effectiveScope = projectId ?? scope;
  const embedded = !!projectId;
  const domains = useDomains();
  const [tab, setTab] = useState<DomainKind>("domain");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
  const { sorted, sort, toggle: toggleSort } = useSort(filtered, sortValue);
  const paged = usePagination(sorted, 25);
  const selected = filtered.find((d) => d.id === selectedId) ?? null;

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
          <input
            className="input !w-[340px] max-w-full"
            type="search"
            aria-label={t("Tìm bản ghi", "Search records")}
            placeholder={
              embedded
                ? t("Tìm tên miền, port, DNS, proxy, ghi chú…", "Search domain, port, DNS, proxy, note…")
                : t("Tìm tên miền, port, dự án, nhà cung cấp, ghi chú…", "Search domain, port, project, provider, note…")
            }
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedId(null);
              paged.setPage(0);
            }}
          />
          {query && (
            <button type="button" className="link" onClick={() => setQuery("")}>
              {t("Xóa lọc", "Clear")}
            </button>
          )}
          <span className="flex-1" />
          <span className="text-[12.5px] text-muted">{t(`${filtered.length} bản ghi`, `${filtered.length} records`)}</span>
        </div>

        <Loaded query={domains}>
          {() =>
            filtered.length ? (
              <>
                <div className="table-scroll scroll-hover max-[860px]:max-h-[65dvh] max-[860px]:flex-auto max-[860px]:overflow-auto">
                  <table className={isDomainTab ? (embedded ? "table min-w-[960px]" : "table min-w-[1060px]") : (embedded ? "table min-w-[780px]" : "table min-w-[890px]")}>
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className={isDomainTab ? (embedded ? "w-[29%]" : "w-[26%]") : "w-[28%]"}>
                          {isDomainTab ? t("Tên miền", "Domain") : t("Tên chứng chỉ / Bản quyền", "Name")}
                        </SortTh>
                        {!embedded && (
                          <SortTh col="project" sort={sort} onSort={toggleSort} className="w-[106px]">{t("Dự án", "Project")}</SortTh>
                        )}
                        {isDomainTab && (
                          <SortTh col="record_type" sort={sort} onSort={toggleSort} className="w-[84px]">
                            {t("Bản ghi", "Record")}
                          </SortTh>
                        )}
                        <SortTh col="target" sort={sort} onSort={toggleSort} className="w-[148px]">
                          {isDomainTab ? t("Trỏ tới / Giá trị", "Target / Value") : t("Server / Trỏ tới", "Target / Server")}
                        </SortTh>
                        <SortTh col="provider" sort={sort} onSort={toggleSort} className="w-[112px]">
                          {t("Nhà cung cấp", "Provider")}
                        </SortTh>
                        {isDomainTab && (
                          <>
                            <SortTh col="proxied" sort={sort} onSort={toggleSort} className="w-[116px]">Proxy</SortTh>
                            <SortTh col="zero_trust" sort={sort} onSort={toggleSort} className="w-[96px]">Zero Trust</SortTh>
                          </>
                        )}
                        <SortTh col="note" sort={sort} onSort={toggleSort}>
                          {t("Ghi chú", "Note")}
                        </SortTh>
                        <SortTh col="expires_on" sort={sort} onSort={toggleSort} className="w-[104px]">{t("Hết hạn", "Expires")}</SortTh>
                        <SortTh col="file_count" sort={sort} onSort={toggleSort} className="w-[74px]">Cert</SortTh>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.items.map((item) => (
                        <tr
                          key={item.id}
                          data-href=""
                          className={item.id === selected?.id ? "is-selected" : ""}
                          onClick={() => setSelectedId(item.id)}
                        >
                          <th className="mono font-medium" title={domainAddress(item)}>
                            {item.name}
                            {isDomainTab && item.port && <span className="font-normal text-muted">:{item.port}</span>}
                            {isDomainTab && item.path && <span className="font-normal text-accent">{item.path}</span>}
                          </th>
                          {!embedded && (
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
                          {isDomainTab && (
                            <td>
                              {item.record_type ? (
                                <span className="tag mono font-semibold">{item.record_type}</span>
                              ) : <span className="text-muted">—</span>}
                            </td>
                          )}
                          <td className="mono text-muted" title={item.target || item.server || undefined}>{item.target || item.server || "—"}</td>
                          <td title={item.provider}>{item.provider || "—"}</td>
                          {isDomainTab && (
                            <>
                              <td>
                                <span
                                  className={`tag gap-1 rounded-full ${item.proxied ? "border-warn/35 bg-warn/12 font-medium text-warn" : "text-muted"}`}
                                  title={item.proxied ? t("Đi qua Proxy (Cloudflare / CDN)", "Proxied (Cloudflare / CDN)") : t("Chỉ phân giải DNS (không qua Proxy)", "DNS only (direct)")}
                                >
                                  <Icon name={item.proxied ? "cloud" : "globe"} size={12} />
                                  {proxyLabel(item.proxied)}
                                </span>
                              </td>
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
                            </>
                          )}
                          <td className="text-muted" title={item.note || undefined}>
                            <span className="block truncate">{item.note || "—"}</span>
                          </td>
                          <td>
                            <ExpiryBadge expiresOn={item.expires_on} />
                          </td>
                          <td className="mono tabular-nums">
                            {item.file_count > 0 ? (
                              <span className="inline-flex items-center gap-1 text-accent">
                                <Icon name="lock" size={12} />
                                {item.file_count}
                              </span>
                            ) : (
                              <span className="text-muted">0</span>
                            )}
                          </td>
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
            onClose={() => setSelectedId(null)}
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
              onClick={() => {
                setTab(key);
                setSelectedId(null);
                paged.setPage(0);
              }}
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
  const { can, canEditServers } = useMe();
  const refresh = useRefresh();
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
              ask={t(`Xóa "${item.name}" cùng toàn bộ file cert đính kèm?`, `Delete "${item.name}" and all attached cert files?`)}
              action={async () => {
                await api("DELETE", `/domains/${item.id}`);
                await refresh();
                toast(t(`Đã xóa ${item.name}`, `Deleted ${item.name}`));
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

      <DomainCertVault domainId={item.id} editable={editable} />
    </QuickPanel>
  );
}

export function DomainCertVault({ domainId, editable }: { domainId: string; editable: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const refresh = useRefresh();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const files = useQuery({
    queryKey: ["domain-files", domainId],
    queryFn: () => api<DomainFile[]>("GET", `/domains/${domainId}/files`),
  });

  const handleUpload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(list)) {
        if (file.size > 5 * 1024 * 1024) {
          toast(t(`File ${file.name} vượt quá 5 MB`, `${file.name} exceeds 5 MB`));
          continue;
        }
        const res = await fetch(`/api/v1/domains/${domainId}/files?name=${encodeURIComponent(file.name)}`, {
          method: "POST",
          credentials: "same-origin",
          body: file,
        });
        if (!res.ok) {
          throw new Error(t(`Không tải lên được ${file.name}`, `Failed to upload ${file.name}`));
        }
      }
      await client.invalidateQueries({ queryKey: ["domain-files", domainId] });
      await refresh();
      toast(t("Đã mã hóa & lưu file chứng chỉ", "Encrypted & stored certificate files"));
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
              accept=".crt,.cer,.pem,.key,.pfx,.p12,.ca-bundle,.csr,.der,.jks,.lic,.license,.txt,.zip"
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
                    onClick={async () => {
                      await api("DELETE", `/domain-files/${file.id}`);
                      await client.invalidateQueries({ queryKey: ["domain-files", domainId] });
                      await refresh();
                      toast(t(`Đã xóa ${file.name}`, `Deleted ${file.name}`));
                    }}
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
  const { can, canEditServers } = useMe();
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

  const projectServers = (servers.data ?? []).filter((s) => !projectId || s.project_id === projectId);
  const cloudflareDomain = kind === "domain" && isCloudflare(provider);

  return (
    <Dialog
      title={record ? t(`Sửa ${record.name}`, `Edit ${record.name}`) : t("Thêm Domain / SSL / Bản quyền", "Add Domain / SSL / License")}
      wide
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
          if (record) {
            await api("PATCH", `/domains/${record.id}`, { ...body, version: record.version });
          } else {
            await api("POST", "/domains", body);
          }
          await refresh();
          toast(t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div className="form-grid">
          <div className="form-field">
            <label>{t("Loại", "Type")}</label>
            <Dropdown
              value={kind}
              options={[
                { value: "domain", label: t("Tên miền (Domain)", "Domain") },
                { value: "ssl", label: t("Chứng chỉ SSL", "SSL Certificate") },
                { value: "license", label: t("Bản quyền (License)", "License") },
              ]}
              onChange={(next) => setKind(next as DomainKind)}
            />
          </div>
          <Field
            label={t("Tên miền / Chứng chỉ / License", "Domain / Cert / License name")}
            name="name"
            className="mono"
            defaultValue={record?.name}
            placeholder={kind === "license" ? "VMware vSphere Enterprise" : "api.company.vn / *.company.vn"}
            required
            autoFocus
          />
          {kind === "domain" && (
            <>
              <Field
                label={t("Cổng (Port)", "Port")}
                name="port"
                type="number"
                min={1}
                max={65535}
                className="mono"
                defaultValue={record?.port ?? ""}
                placeholder={t("Tùy chọn, vd: 8443, 9090", "Optional, e.g. 8443, 9090")}
              />
              <Field
                label="Subpath"
                name="path"
                className="mono"
                defaultValue={record?.path ?? ""}
                placeholder={t("Tùy chọn, vd: /cms, /api/v1", "Optional, e.g. /cms, /api/v1")}
              />
            </>
          )}
          {!fixedProjectId && (
            <div className="form-field">
              <label>{t("Dự án", "Project")}</label>
              <Dropdown
                value={projectId}
                options={[
                  { value: "", label: canEditShared ? t("Dùng chung / Không gắn dự án", "Shared / No project") : t("Chọn dự án", "Select project") },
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
            <label>{t("Server gắn kèm", "Linked server")}</label>
            <Dropdown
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
            label={kind === "domain" ? t("Nhà cung cấp DNS", "DNS Provider") : t("Nhà cung cấp / CA", "Provider / CA")}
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
          <Field label={t("Ngày hết hạn", "Expiration date")} name="expires_on" type="date" defaultValue={record?.expires_on ?? ""} />
          <div className="form-field">
            <label htmlFor="domain-cost">{t("Chi phí gia hạn", "Renewal cost")}</label>
            <div className="flex items-center gap-2">
              <input
                id="domain-cost"
                type="text"
                inputMode="numeric"
                className="input mono flex-1"
                placeholder="1.500.000"
                value={costText}
                onChange={(event) => setCostText(formatDigits(event.target.value))}
              />
              <Dropdown className="!w-[92px] flex-none" value={currency} options={CURRENCIES} onChange={setCurrency} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
          {kind === "domain" && (
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="checkbox" checked={proxied} onChange={(e) => setProxied(e.target.checked)} />
              <span>{t("Đi qua Proxy (Cloudflare / CDN)", "Proxied (Cloudflare / CDN)")}</span>
            </label>
          )}
          {cloudflareDomain && (
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="checkbox" checked={zeroTrust} onChange={(e) => setZeroTrust(e.target.checked)} />
              <span>{t("Đã qua Cloudflare Zero Trust", "Behind Cloudflare Zero Trust")}</span>
            </label>
          )}
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
            <span>{t("Tự động gia hạn", "Auto-renew enabled")}</span>
          </label>
        </div>
        <TextField
          label={t("Ghi chú", "Notes")}
          name="note"
          rows={3}
          defaultValue={record?.note}
          placeholder={kind === "domain" ? t("vd: Web CMS nội bộ, Cổng API mobile…", "e.g. Internal CMS web, Mobile API gateway…") : undefined}
        />
      </Form>
    </Dialog>
  );
}

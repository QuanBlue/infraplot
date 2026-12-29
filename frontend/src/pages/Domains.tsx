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
  Tabs,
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

export function Domains({ projectId }: { projectId?: string } = {}) {
  const t = useT();
  const { can, canEditServers } = useMe();
  const [scope] = useProjectScope();
  const effectiveScope = projectId ?? scope;
  const embedded = !!projectId;
  const domains = useDomains();
  const [tab, setTab] = useState<"all" | DomainKind>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<DomainRow | null | "new">(null);

  const canCreate = can("projects.edit") || canEditServers(effectiveScope || undefined);

  const filtered = useMemo(() => {
    return (domains.data ?? []).filter((item) => {
      if (effectiveScope && item.project_id !== effectiveScope) return false;
      if (tab !== "all" && item.kind !== tab) return false;
      if (query.trim() && !matches(query, item.name, item.project, item.project_name, item.server, item.target, item.provider, item.note)) {
        return false;
      }
      return true;
    });
  }, [domains.data, effectiveScope, tab, query]);

  const { sorted, sort, toggle: toggleSort } = useSort(
    filtered,
    (item, key: "name" | "kind" | "project" | "target" | "provider" | "expires" | "files") => {
      switch (key) {
        case "name":
          return item.name;
        case "kind":
          return item.kind;
        case "project":
          return item.project ?? "";
        case "target":
          return item.target || item.server || "";
        case "provider":
          return item.provider;
        case "expires":
          return item.expires_on ?? "9999-12-31";
        case "files":
          return item.file_count;
      }
    },
  );
  const paged = usePagination(sorted, 25);
  const selected = (domains.data ?? []).find((d) => d.id === selectedId) ?? null;

  const content = (
    <>
      <Panel className={embedded ? "min-w-0 flex-1" : "panel--fill"}>
        <div className="cluster">
          <div className="flex-1">
            {embedded ? (
              <h2>{t("Tên miền, SSL & Bản quyền", "Domains, SSL & Licenses")}</h2>
            ) : (
              <h1>{t("Tên miền, SSL & Bản quyền", "Domains, SSL & Licenses")}</h1>
            )}
            <p className="text-muted">
              {t("Theo dõi ngày hết hạn và lưu trữ file chứng chỉ (Cert Vault) mã hóa an toàn.", "Track expiration dates and store encrypted SSL/license files safely.")}
            </p>
          </div>
          <a
            className="btn"
            href={`/api/v1/domains/export?${new URLSearchParams({ ...(effectiveScope ? { project_id: effectiveScope } : {}), ...(tab !== "all" ? { kind: tab } : {}) }).toString()}`}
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

        <Tabs
          label={t("Phân loại", "Category")}
          value={tab}
          onChange={(next) => {
            setTab(next);
            paged.setPage(0);
          }}
          items={[
            ["all", t("Tất cả", "All")],
            ["domain", t("Tên miền", "Domains")],
            ["ssl", t("Chứng chỉ SSL", "SSL Certs")],
            ["license", t("Bản quyền", "Licenses")],
          ]}
        />

        <div className="cluster">
          <input
            className="input !w-[260px]"
            type="search"
            placeholder={
              embedded
                ? t("Tìm tên miền, IP, server, nhà cung cấp…", "Search domain, IP, server, provider…")
                : t("Tìm tên miền, dự án, IP, nhà cung cấp…", "Search domain, project, IP, provider…")
            }
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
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
                <div className={embedded ? "overflow-x-auto scroll-hover" : "table-scroll scroll-hover"}>
                  <table className={`table min-w-[700px] ${selected ? "is-compact" : ""}`}>
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className={embedded ? "w-[30%]" : "w-[24%]"}>
                          {t("Tên miền / Chứng chỉ", "Domain / Name")}
                        </SortTh>
                        <SortTh col="kind" sort={sort} onSort={toggleSort} className="w-[12%]">{t("Loại", "Type")}</SortTh>
                        {!embedded && (
                          <SortTh col="project" sort={sort} onSort={toggleSort} className="w-[12%]">{t("Dự án", "Project")}</SortTh>
                        )}
                        <SortTh col="target" sort={sort} onSort={toggleSort} className={embedded ? "w-[22%]" : "w-[18%]"}>
                          {t("Trỏ tới (IP / Server)", "Target")}
                        </SortTh>
                        <SortTh col="provider" sort={sort} onSort={toggleSort} className={embedded ? "w-[16%]" : "w-[14%]"}>
                          {t("Nhà cung cấp", "Provider")}
                        </SortTh>
                        <SortTh col="expires" sort={sort} onSort={toggleSort} className="w-[13%]">{t("Hết hạn", "Expires")}</SortTh>
                        <SortTh col="files" sort={sort} onSort={toggleSort} className="w-[7%]">Cert</SortTh>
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
                          <th className="mono font-medium">{item.name}</th>
                          <td>
                            <span className="tag">{t(KIND_LABELS[item.kind][0], KIND_LABELS[item.kind][1])}</span>
                          </td>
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
                          <td className="mono text-muted">{item.target || item.server || "—"}</td>
                          <td>{item.provider || "—"}</td>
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
            ) : (
              <Empty title={t("Chưa có tên miền / SSL / bản quyền nào", "No domains, SSL certs, or licenses yet")}>
                <span>{t("Thêm bản ghi để theo dõi ngày hết hạn và lưu trữ file chứng chỉ an toàn.", "Add records to track expiry dates and keep encrypted certificate backups.")}</span>
              </Empty>
            )
          }
        </Loaded>
      </Panel>

      {selected && (
        <DomainDetailPanel
          item={selected}
          onClose={() => setSelectedId(null)}
          onEdit={() => setEditing(selected)}
        />
      )}

      {editing && (
        <DomainDialog
          record={editing === "new" ? null : editing}
          fixedProjectId={effectiveScope || undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );

  return embedded ? <div className="flex min-w-0 items-start gap-3">{content}</div> : content;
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

  return (
    <QuickPanel
      label={item.name}
      title={item.name}
      status={<ExpiryBadge expiresOn={item.expires_on} />}
      onClose={onClose}
      width={380}
    >
      <div className="cluster justify-between">
        <span className="tag">{t(KIND_LABELS[item.kind][0], KIND_LABELS[item.kind][1])}</span>
        <div className="cluster">
          <CopyButton small value={item.name} />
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
        {item.target && (
          <Row label={t("Trỏ tới (IP / VIP)", "Target")} mono>
            {item.target}
          </Row>
        )}
        {item.provider && <Row label={t("Nhà cung cấp / CA", "Provider / CA")}>{item.provider}</Row>}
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
  fixedProjectId,
  onClose,
}: {
  record: DomainRow | null;
  fixedProjectId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const projects = useProjects();
  const servers = useServers();

  const [kind, setKind] = useState<DomainKind>(record?.kind ?? "domain");
  const { can, canEditServers } = useMe();
  const canEditShared = can("servers.edit") || can("projects.edit");
  const [projectId, setProjectId] = useState<string>(fixedProjectId ?? record?.project_id ?? "");
  const [serverId, setServerId] = useState<string>(record?.server_id ?? "");
  const [autoRenew, setAutoRenew] = useState<boolean>(record?.auto_renew ?? false);
  const [costText, setCostText] = useState(record?.cost != null ? formatDigits(String(record.cost)) : "");
  const [currency, setCurrency] = useState(record?.currency || "VND");

  const projectServers = (servers.data ?? []).filter((s) => !projectId || s.project_id === projectId);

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
          const body: DomainInput = {
            kind,
            name: text("name"),
            project_id: projectId || null,
            server_id: serverId || null,
            target: text("target"),
            provider: text("provider"),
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
          <Field
            label={t("Trỏ tới (IP / IP VIP / CNAME)", "Target (IP / VIP / CNAME)")}
            name="target"
            className="mono"
            defaultValue={record?.target}
            placeholder="10.20.20.100"
          />
          <Field
            label={t("Nhà cung cấp / CA", "Provider / CA")}
            name="provider"
            defaultValue={record?.provider}
            placeholder={t("vd: DigiCert, Mắt Bão, Internal CA", "e.g. DigiCert, Internal CA")}
          />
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
        <label className="flex cursor-pointer items-center gap-2 text-[13px]">
          <input type="checkbox" className="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
          <span>{t("Tự động gia hạn", "Auto-renew enabled")}</span>
        </label>
        <TextField label={t("Ghi chú", "Notes")} name="note" rows={3} defaultValue={record?.note} />
      </Form>
    </Dialog>
  );
}

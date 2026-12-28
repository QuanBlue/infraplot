import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { api } from "../api/client";
import type { LbListener, ProjectService, ProjectSubnet, ProjectVpc, ServerRow, ServiceDetails, ServiceInput } from "../api/types";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { toast } from "./toast";
import { ActionButton, Button, CopyButton, Dialog, Dropdown, Field, Form, IconButton, Pagination, Status, TextField, usePagination } from "./ui";

type Kind = ProjectService["kind"];

const SECTIONS: { kind: Kind; title: string }[] = [
  { kind: "load_balancer", title: "Load Balancer" },
  { kind: "object_storage", title: "Object Storage" },
  { kind: "file_storage", title: "File Storage" },
  { kind: "nas", title: "NAS" },
];

const emptyDetails: ServiceDetails = {
  flavor: "",
  algorithm: "",
  listeners: [],
  access: "",
  encryption: "",
  storage_class: "",
  used: "",
  objects: null,
  ip_restriction: false,
  protocol: "",
  zone: "",
  access_rules: [],
};

const wrap = "!h-auto !py-3 align-middle !whitespace-normal [overflow-wrap:anywhere]";

export function ProjectCloudServices({
  kind: shown,
  projectId,
  projectCode,
  editable,
  vpcs,
  subnets,
  servers,
}: {
  kind: Kind;
  projectId: string;
  projectCode: string;
  editable: boolean;
  vpcs: ProjectVpc[];
  subnets: ProjectSubnet[];
  servers: ServerRow[];
}) {
  const t = useT();
  const client = useQueryClient();
  const services = useQuery({
    queryKey: ["project-services", projectId],
    queryFn: () => api<ProjectService[]>("GET", `/projects/${projectId}/services`),
  });
  const [edit, setEdit] = useState<{ kind: Kind; record: ProjectService | null } | null>(null);
  const reload = () => client.invalidateQueries({ queryKey: ["project-services", projectId] });

  const serverName = (id: string) => servers.find((s) => s.id === id)?.name ?? "?";
  const network = (s: ProjectService) => {
    const vpc = vpcs.find((v) => v.id === s.vpc_id)?.name;
    const subnet = subnets.find((n) => n.id === s.subnet_id);
    return (
      <>
        <div>{vpc ?? "—"}</div>
        {subnet && <div className="mono text-[11.5px] text-muted">{subnet.cidr}</div>}
      </>
    );
  };

  const headers = (kind: Kind): { label: string; width?: string }[] => {
    if (kind === "load_balancer")
      return [
        { label: "VPC / Subnet", width: "w-[16%]" },
        { label: "VIP / Public IP", width: "w-[21%]" },
        { label: "Listener → Backend" },
      ];
    if (kind === "object_storage")
      return [
        { label: "Region", width: "w-[15%]" },
        { label: t("Truy cập", "Access"), width: "w-[26%]" },
        { label: t("Hạn mức", "Quota"), width: "w-[15%]" },
      ];
    return [
      { label: "VPC / Subnet", width: "w-[17%]" },
      { label: "Mount target", width: "w-[28%]" },
      { label: t("Dung lượng · Access rule", "Capacity · Access rules") },
    ];
  };

  const nameWidth = (kind: Kind) => (kind === "object_storage" ? "w-[32%]" : kind === "load_balancer" ? "w-[28%]" : "w-[26%]");

  const cells = (s: ProjectService) => {
    const d = s.details;
    if (s.kind === "load_balancer")
      return [
        <div className="space-y-1">{network(s)}</div>,
        <div className="space-y-1.5">
          {s.endpoint ? (
            <div className="flex items-center gap-1.5">
              <span className="inline-flex w-[44px] flex-none items-center justify-center rounded border border-border bg-subtle px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                VIP
              </span>
              <span className="mono text-[12.5px] font-medium text-text">{s.endpoint}</span>
              <CopyButton small value={s.endpoint} />
            </div>
          ) : !s.public_ip ? (
            <span className="text-muted">—</span>
          ) : null}
          {s.public_ip && (
            <div className="flex items-center gap-1.5">
              <span className="inline-flex w-[44px] flex-none items-center justify-center rounded border border-accent/25 bg-accent-soft px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent">
                Public
              </span>
              <span className="mono text-[12.5px] text-text">{s.public_ip}</span>
              <CopyButton small value={s.public_ip} />
            </div>
          )}
        </div>,
        d.listeners.length ? (
          <div className="space-y-2.5">
            {d.listeners.map((l, i) => {
              const backends = l.server_ids
                .map((sid) => ({ id: sid, name: serverName(sid) }))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
              return (
                <div key={i} className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mono inline-flex items-center rounded-md border border-border bg-subtle px-2 py-0.5 text-[11.5px] font-semibold text-text">
                      {l.protocol.toUpperCase()} {l.port} → {l.target_port || l.port}
                    </span>
                    {backends.length > 0 && (
                      <span className="text-[11px] text-muted tabular-nums">
                        {t(`${backends.length} server`, `${backends.length} ${backends.length === 1 ? "server" : "servers"}`)}
                      </span>
                    )}
                  </div>
                  {backends.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {backends.map((srv) => (
                        <Link
                          key={srv.id}
                          to={`/servers/${srv.id}`}
                          className="inline-flex items-center rounded border border-border/80 bg-surface px-1.5 py-0.5 text-[11.5px] font-medium text-text no-underline transition-colors hover:border-accent/50 hover:bg-accent-soft/40 hover:text-accent"
                        >
                          {srv.name}
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-muted">{t("Chưa gắn backend server", "No backend servers")}</div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <span className="text-muted">—</span>
        ),
      ];
    if (s.kind === "object_storage")
      return [
        <span className="mono text-[13px]">{s.region || "—"}</span>,
        <div className="space-y-1.5">
          <div>
            <span className="tag">{d.access === "public" ? "Public" : "Private"}</span>
          </div>
          <div className="text-[11.5px] leading-snug text-muted">
            {t("Mã hóa", "Encryption")}: {d.encryption || "—"} · {d.storage_class || "—"}
            {d.ip_restriction && ` · ${t("Giới hạn IP", "IP restricted")}`}
          </div>
        </div>,
        <div className="space-y-1">
          <div className="mono font-medium text-text">
            {s.size_gb ? `${s.size_gb} GB` : t("Không giới hạn", "Unlimited")}
          </div>
          {s.endpoint && (
            <div className="mono truncate text-[11.5px] text-muted" title={s.endpoint}>
              {s.endpoint}
            </div>
          )}
        </div>,
      ];
    return [
      <div className="space-y-1">{network(s)}</div>,
      s.endpoint ? (
        <div className="flex items-start gap-1.5">
          <span className="mono min-w-0 flex-1 text-[12.5px] leading-snug">{s.endpoint}</span>
          <CopyButton small value={s.endpoint} />
        </div>
      ) : (
        <span className="text-muted">—</span>
      ),
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mono font-medium">{s.size_gb ? `${s.size_gb} GB` : "—"}</span>
          <span className="tag">{d.protocol.toUpperCase()}</span>
          {d.flavor && <span className="text-[12px] text-muted">{d.flavor}</span>}
        </div>
        {d.access_rules.map((rule, i) => (
          <div key={i} className="mono text-[11.5px] text-muted">
            {rule.cidr} · {rule.level.toUpperCase()}
          </div>
        ))}
      </div>,
    ];
  };

  const activeSection = SECTIONS.find((s) => s.kind === shown) ?? SECTIONS[0]!;
  const rows = (services.data ?? []).filter((s) => s.kind === activeSection.kind);
  const paged = usePagination(rows, 10);

  return (
    <>
      <section className="profile-card">
        <div className="profile-card__head flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2>{activeSection.title}</h2>
              <span className="proj-count-pill">{rows.length}</span>
            </div>
          </div>
          <div className="cluster">
            <a
              className="btn btn--small"
              href={`/api/v1/projects/${projectId}/cloud-network/export?section=${activeSection.kind}`}
              download={`${activeSection.kind}-${projectCode}.xlsx`}
            >
              <Icon name="download" size={13} />
              {t("Xuất Excel", "Export Excel")}
            </a>
            {editable && (
              <Button small onClick={() => setEdit({ kind: activeSection.kind, record: null })}>
                <Icon name="plus" size={13} />
                {t("Thêm", "Add")} {activeSection.title}
              </Button>
            )}
          </div>
        </div>
        <div className="profile-card__body flex flex-col gap-3">
          {rows.length === 0 ? (
            <p className="py-2 text-muted">
              {t(`Chưa có ${activeSection.title} nào.`, `No ${activeSection.title} yet.`)}
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="table table-fixed min-w-[780px]">
                  <thead>
                    <tr>
                      <th className={nameWidth(activeSection.kind)}>{t("Tên / ID", "Name / ID")}</th>
                      {headers(activeSection.kind).map((h) => (
                        <th key={h.label} className={h.width}>
                          {h.label}
                        </th>
                      ))}
                      <th className="w-[104px]">{t("Trạng thái", "Status")}</th>
                      {editable && <th className="w-[76px]" />}
                    </tr>
                  </thead>
                  <tbody>
                    {paged.items.map((s) => (
                      <tr key={s.id}>
                        <th className={`font-semibold ${wrap}`}>
                          <div className="space-y-1">
                            <div className="leading-snug text-text">{s.name}</div>
                            {s.external_id && (
                              <div className="inline-flex max-w-full items-center gap-1 font-normal text-muted">
                                <span className="mono truncate text-[11px]" title={s.external_id}>
                                  {s.external_id}
                                </span>
                                <CopyButton small value={s.external_id} />
                              </div>
                            )}
                            {s.note && (
                              <div className="whitespace-pre-wrap text-[11.5px] font-normal leading-relaxed text-muted">
                                {s.note}
                              </div>
                            )}
                          </div>
                        </th>
                        {cells(s).map((cell, i) => (
                          <td key={i} className={wrap}>
                            {cell}
                          </td>
                        ))}
                        <td className="!h-auto !py-3 align-middle">
                          <Status tone={s.status === "active" ? "ok" : s.status === "pending" ? "warn" : "off"}>
                            {s.status === "active" ? t("Đang chạy", "Active") : s.status === "pending" ? t("Chờ duyệt", "Pending") : t("Tạm dừng", "Inactive")}
                          </Status>
                        </td>
                        {editable && (
                          <td className="!h-auto !py-3 align-middle text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button small variant="quiet" title={t("Sửa", "Edit")} onClick={() => setEdit({ kind: activeSection.kind, record: s })}>
                                <Icon name="edit" size={13} />
                              </Button>
                              <ActionButton
                                small
                                variant="quiet"
                                ask={t(`Xóa "${s.name}"?`, `Delete "${s.name}"?`)}
                                action={async () => {
                                  await api("DELETE", `/services/${s.id}`);
                                  await reload();
                                  toast(t(`Đã xóa ${s.name}`, `Deleted ${s.name}`));
                                }}
                              >
                                <Icon name="trash" size={13} />
                              </ActionButton>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > 10 && (
                <Pagination
                  page={paged.page}
                  pages={paged.pages}
                  pageSize={paged.pageSize}
                  total={paged.total}
                  start={paged.start}
                  end={paged.end}
                  onPage={paged.setPage}
                  onPageSize={paged.setPageSize}
                />
              )}
            </>
          )}
        </div>
      </section>
      {edit && (
        <ServiceDialog
          projectId={projectId}
          kind={edit.kind}
          record={edit.record}
          vpcs={vpcs}
          subnets={subnets}
          servers={servers}
          onClose={() => setEdit(null)}
          onSaved={reload}
        />
      )}
    </>
  );
}

function Choice({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (next: string) => void }) {
  return (
    <div className="form-field">
      <label>{label}</label>
      <Dropdown aria-label={label} value={value} options={options.map(([v, l]) => ({ value: v, label: l }))} onChange={onChange} />
    </div>
  );
}

function ServiceDialog({
  projectId,
  kind,
  record,
  vpcs,
  subnets,
  servers,
  onClose,
  onSaved,
}: {
  projectId: string;
  kind: Kind;
  record: ProjectService | null;
  vpcs: ProjectVpc[];
  subnets: ProjectSubnet[];
  servers: ServerRow[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const title = SECTIONS.find((s) => s.kind === kind)!.title;
  const lb = kind === "load_balancer";
  const bucket = kind === "object_storage";
  const files = kind === "file_storage" || kind === "nas";
  const [status, setStatus] = useState<string>(record?.status ?? "active");
  const [vpc, setVpc] = useState(record?.vpc_id ?? "");
  const [subnet, setSubnet] = useState(record?.subnet_id ?? "");
  const [details, setDetails] = useState<ServiceDetails>(() => ({
    ...emptyDetails,
    access: bucket ? "private" : "",
    protocol: files ? "nfs" : "",
    ...record?.details,
  }));
  const set = (part: Partial<ServiceDetails>) => setDetails((prev) => ({ ...prev, ...part }));
  const listener = (index: number, part: Partial<LbListener>) =>
    set({ listeners: details.listeners.map((l, i) => (i === index ? { ...l, ...part } : l)) });
  const rule = (index: number, part: Partial<ServiceDetails["access_rules"][number]>) =>
    set({ access_rules: details.access_rules.map((r, i) => (i === index ? { ...r, ...part } : r)) });

  return (
    <Dialog
      title={record ? `${t("Sửa", "Edit")} ${record.name}` : `${t("Thêm", "Add")} ${title}`}
      wide
      className={lb ? "!w-[min(860px,calc(100vw-32px))]" : ""}
      onClose={onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: ServiceInput = {
            kind,
            name: text("name"),
            external_id: text("external_id"),
            region: text("region"),
            status,
            vpc_id: vpc || null,
            subnet_id: subnet || null,
            endpoint: text("endpoint"),
            public_ip: text("public_ip"),
            size_gb: text("size_gb") ? Number(text("size_gb")) : null,
            details: {
              ...details,
              flavor: text("flavor"),
              algorithm: text("algorithm"),
              encryption: text("encryption"),
              storage_class: text("storage_class"),
              used: "",
              zone: text("zone"),
              objects: null,
            },
            note: text("note"),
          };
          if (record) await api("PATCH", `/services/${record.id}`, { ...body, version: record.version });
          else await api("POST", `/projects/${projectId}/services`, body);
          await onSaved();
          toast(t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div className="form-grid">
          <Field label={t("Tên", "Name")} name="name" defaultValue={record?.name} required autoFocus />
          <Field label="ID" name="external_id" className="mono" defaultValue={record?.external_id} />
          <Field label="Region" name="region" className="mono" defaultValue={record?.region} />
          <Choice
            label={t("Trạng thái", "Status")}
            value={status}
            options={[
              ["active", t("Đang chạy", "Active")],
              ["pending", t("Chờ duyệt", "Pending")],
              ["inactive", t("Tạm dừng", "Inactive")],
            ]}
            onChange={setStatus}
          />
          {!bucket && (
            <>
              <Choice
                label="VPC"
                value={vpc}
                options={[["", t("Không gắn VPC", "Not bound to a VPC")], ...vpcs.map((v): [string, string] => [v.id, `${v.name} (${v.cidr})`])]}
                onChange={(next) => {
                  setVpc(next);
                  setSubnet("");
                }}
              />
              <Choice
                label="Subnet"
                value={subnet}
                options={[
                  ["", vpc ? t("Chưa chọn", "None") : t("Chọn VPC trước", "Pick a VPC first")],
                  ...subnets.filter((s) => s.vpc_id === vpc).map((s): [string, string] => [s.id, `${s.name} (${s.cidr})`]),
                ]}
                onChange={setSubnet}
              />
              <Field label={lb ? "VIP" : "Mount target"} name="endpoint" className="mono" defaultValue={record?.endpoint} placeholder={lb ? "10.0.0.10" : "10.0.0.20:/shares/data"} />
            </>
          )}
          {bucket && <Field label="Endpoint URL" name="endpoint" className="mono" defaultValue={record?.endpoint} />}
          {lb && (
            <>
              <Field label="Public IP" name="public_ip" className="mono" defaultValue={record?.public_ip} />
              <Field label={t("Loại (Application / Network)", "Type (Application / Network)")} name="flavor" defaultValue={details.flavor} />
              <Field label={t("Thuật toán cân bằng", "Balancing algorithm")} name="algorithm" defaultValue={details.algorithm} placeholder="round_robin" />
            </>
          )}
          {!lb && (
            <Field
              label={bucket ? t("Dung lượng tối đa (GB, trống = không giới hạn)", "Quota (GB, empty = unlimited)") : t("Dung lượng (GB)", "Capacity (GB)")}
              name="size_gb"
              type="number"
              min={1}
              defaultValue={record?.size_gb ?? ""}
            />
          )}
          {bucket && (
            <>
              <Choice label={t("Quyền truy cập", "Access")} value={details.access} options={[["private", "Private"], ["public", "Public"]]} onChange={(access) => set({ access })} />
              <Choice
                label={t("Giới hạn IP truy cập", "IP restriction")}
                value={details.ip_restriction ? "on" : "off"}
                options={[["off", t("Tắt", "Disabled")], ["on", t("Bật", "Enabled")]]}
                onChange={(v) => set({ ip_restriction: v === "on" })}
              />
              <Field label={t("Mã hóa", "Encryption")} name="encryption" defaultValue={details.encryption} />
              <Field label="Storage class" name="storage_class" className="mono" defaultValue={details.storage_class} placeholder="STANDARD" />
            </>
          )}
          {files && (
            <>
              <Choice label={t("Giao thức", "Protocol")} value={details.protocol} options={[["nfs", "NFS"], ["smb", "SMB / CIFS"], ["iscsi", "iSCSI"]]} onChange={(protocol) => set({ protocol })} />
              <Field label={t("Loại", "Tier")} name="flavor" defaultValue={details.flavor} placeholder="Classic" />
              <Field label="Zone" name="zone" className="mono" defaultValue={details.zone} />
            </>
          )}
        </div>

        {lb && (
          <div className="flex flex-col gap-2.5">
            <div className="cluster justify-between">
              <h3 className="text-[13px] font-semibold">Listener</h3>
              <Button small onClick={() => set({ listeners: [...details.listeners, { protocol: "https", port: "443", target_port: "", server_ids: [] }] })}>
                <Icon name="plus" size={12} />
                Listener
              </Button>
            </div>
            {details.listeners.map((l, i) => (
              <div key={i} className="flex flex-col gap-2.5 rounded-lg border border-border bg-subtle/25 p-3">
                <div className="grid grid-cols-[120px_1fr_1fr_32px] items-end gap-2">
                  <div className="form-field">
                    <label>{t("Giao thức", "Protocol")}</label>
                    <Dropdown
                      aria-label={t("Giao thức", "Protocol")}
                      value={l.protocol}
                      options={["http", "https", "tcp", "udp"].map((v) => ({ value: v, label: v.toUpperCase() }))}
                      onChange={(protocol) => listener(i, { protocol })}
                    />
                  </div>
                  <div className="form-field">
                    <label>{t("Cổng nhận", "Listen port")}</label>
                    <input className="input mono" aria-label="Port" placeholder="443" required value={l.port} onChange={(e) => listener(i, { port: e.target.value })} />
                  </div>
                  <div className="form-field">
                    <label>{t("Cổng backend", "Backend port")}</label>
                    <input className="input mono" aria-label="Backend port" placeholder="30443" value={l.target_port} onChange={(e) => listener(i, { target_port: e.target.value })} />
                  </div>
                  <IconButton label={t("Xóa listener", "Remove listener")} onClick={() => set({ listeners: details.listeners.filter((_, at) => at !== i) })}>
                    <Icon name="close" size={14} />
                  </IconButton>
                </div>
                <div className="form-field">
                  <label>{t("Backend server", "Backend servers")}</label>
                  <ServerMultiSelect
                    servers={servers}
                    selected={l.server_ids}
                    onChange={(server_ids) => listener(i, { server_ids })}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {files && (
          <div className="flex flex-col gap-2">
            <div className="cluster justify-between">
              <h3 className="text-[13px] font-semibold">Access rule</h3>
              <Button small onClick={() => set({ access_rules: [...details.access_rules, { cidr: subnets.find((s) => s.id === subnet)?.cidr ?? "", level: "rw" }] })}>
                <Icon name="plus" size={12} />
                Access rule
              </Button>
            </div>
            {details.access_rules.map((r, i) => (
              <div key={i} className="grid grid-cols-[1fr_160px_30px] items-center gap-2">
                <input className="input mono" aria-label="CIDR" placeholder="10.0.0.0/24" required value={r.cidr} onChange={(e) => rule(i, { cidr: e.target.value })} />
                <Dropdown
                  aria-label="Access level"
                  value={r.level}
                  options={[{ value: "rw", label: "Read / Write" }, { value: "ro", label: "Read only" }]}
                  onChange={(level) => rule(i, { level })}
                />
                <IconButton small label={t("Xóa rule", "Remove rule")} onClick={() => set({ access_rules: details.access_rules.filter((_, at) => at !== i) })}>
                  <Icon name="close" size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
        <TextField label={t("Ghi chú", "Note")} name="note" rows={4} defaultValue={record?.note} />
      </Form>
    </Dialog>
  );
}

/** Searchable multi-select dropdown for picking LB backend servers without flooding the modal. */
function ServerMultiSelect({
  servers,
  selected,
  onChange,
}: {
  servers: ServerRow[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [rect, setRect] = useState<{ left: number; top: number; width: number; maxHeight: number; openUp: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const sortedServers = useMemo(
    () => [...servers].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [servers],
  );
  const selectedServers = useMemo(
    () => sortedServers.filter((s) => selected.includes(s.id)),
    [sortedServers, selected],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sortedServers;
    return sortedServers.filter(
      (s) => s.name.toLowerCase().includes(q) || (s.primary_ip ?? "").toLowerCase().includes(q) || s.ips.toLowerCase().includes(q),
    );
  }, [sortedServers, query]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const place = () => {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const openUp = below < 220 && above > below;
      const maxHeight = Math.max(160, Math.min(300, openUp ? above : below));
      setRect({
        left: Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8)),
        top: openUp ? r.top - 4 : r.bottom + 4,
        width: r.width,
        maxHeight,
        openUp,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    requestAnimationFrame(() => searchRef.current?.focus());
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  const selectFiltered = () => {
    const set = new Set(selected);
    for (const s of filtered) set.add(s.id);
    onChange([...set]);
  };
  const portalHost = triggerRef.current?.closest("dialog") ?? document.body;

  if (servers.length === 0) {
    return <span className="text-[12px] text-muted">{t("Dự án chưa có server.", "No servers in this project.")}</span>;
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`dd-trigger w-full ${open ? "is-open" : ""}`}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {selectedServers.length === 0 ? (
            <span className="text-muted">{t("Chọn backend server…", "Select backend servers…")}</span>
          ) : selectedServers.length <= 3 ? (
            selectedServers.map((s) => s.name).join(", ")
          ) : (
            `${selectedServers[0]?.name}, ${selectedServers[1]?.name} (+${selectedServers.length - 2})`
          )}
        </span>
        {selectedServers.length > 0 && (
          <span className="proj-count-pill !h-[18px] !min-w-[18px] !px-1.5 !text-[10.5px]">
            {selectedServers.length}
          </span>
        )}
        <Icon name="down" size={14} className={`dd-trigger__chev ${open ? "is-open" : ""}`} />
      </button>

      {selectedServers.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selectedServers.map((s) => (
            <span
              key={s.id}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-[12px] text-text"
            >
              <span className="font-medium">{s.name}</span>
              {s.primary_ip && <span className="mono text-[11px] text-muted">{s.primary_ip}</span>}
              <button
                type="button"
                aria-label={t(`Bỏ ${s.name}`, `Remove ${s.name}`)}
                onClick={() => toggle(s.id)}
                className="ml-0.5 inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-muted hover:text-error"
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            className="dd-menu flex flex-col !overflow-hidden !p-0"
            style={{
              position: "fixed",
              left: rect.left,
              top: rect.top,
              width: rect.width,
              maxHeight: rect.maxHeight,
              transform: rect.openUp ? "translateY(-100%)" : undefined,
              zIndex: 90,
            }}
          >
            <div className="flex items-center gap-2 border-b border-border p-2">
              <input
                ref={searchRef}
                type="search"
                className="input !h-8 !text-[12.5px]"
                placeholder={t("Tìm tên server hoặc IP…", "Search server name or IP…")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-between border-b border-border bg-subtle/40 px-2.5 py-1 text-[11.5px]">
              <button
                type="button"
                onClick={selectFiltered}
                className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent hover:underline"
              >
                {query.trim()
                  ? t(`Chọn tất cả kết quả (${filtered.length})`, `Select matching (${filtered.length})`)
                  : t(`Chọn tất cả (${filtered.length})`, `Select all (${filtered.length})`)}
              </button>
              {selected.length > 0 && (
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="cursor-pointer border-0 bg-transparent p-0 text-muted hover:text-text"
                >
                  {t("Bỏ chọn hết", "Clear all")}
                </button>
              )}
            </div>
            <div className="scroll-hover min-h-0 flex-1 overflow-y-auto p-1">
              {filtered.length === 0 ? (
                <div className="px-2 py-3 text-center text-[12px] text-muted">
                  {t("Không tìm thấy server phù hợp.", "No matching servers.")}
                </div>
              ) : (
                filtered.map((s) => {
                  const checked = selected.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggle(s.id)}
                      className={`dd-option ${checked ? "is-selected" : ""}`}
                    >
                      <input type="checkbox" readOnly tabIndex={-1} checked={checked} className="checkbox pointer-events-none" />
                      <span className="min-w-0 flex-1 truncate text-left font-medium">{s.name}</span>
                      {s.primary_ip && <span className="mono flex-none text-[11.5px] text-muted">{s.primary_ip}</span>}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          portalHost,
        )}
    </div>
  );
}

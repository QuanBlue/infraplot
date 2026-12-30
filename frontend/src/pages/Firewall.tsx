import { useTableOptions } from "../components/TableOptions";
import { useTableQuery } from "../lib/tableQuery";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { useFirewall, useProjects, useRefresh, useServers } from "../api/queries";
import type { FirewallInput, FirewallRow, ProjectSecurityGroup, ProjectVpc } from "../api/types";
import { Icon } from "../components/Icon";
import { SearchInput } from "../components/SearchInput";
import { toast } from "../components/toast";
import {
  Button,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Form,
  Loaded,
  Pagination,
  Panel,
  SortTh,
  Status,
  TextField,
  usePagination,
  useSort,
} from "../components/ui";
import { useKept, useUndoDelete } from "../components/undoDelete";
import { matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

const STATUS_META: Record<FirewallRow["status"], [string, string, "off" | "warn" | "ok"]> = {
  draft: ["Nháp", "Draft", "off"],
  pending: ["Chờ duyệt", "Pending", "warn"],
  active: ["Đã mở", "Active", "ok"],
  closed: ["Đã đóng", "Closed", "off"],
};

const DIR_LABELS: Record<FirewallRow["direction"], string> = {
  inbound: "Inbound",
  outbound: "Outbound",
  internal: "Internal",
};

export function Firewall() {
  const t = useT();
  const { can, canEditServers } = useMe();
  const [scope] = useProjectScope();
  const remove = useUndoDelete();
  const rules = useFirewall();
  const projects = useProjects();
  const state = useTableQuery("fw.", {
    q: null, project: projects.data?.map(p => p.id) ?? null, status: Object.keys(STATUS_META),
  }, ["project", "direction", "source", "destination", "port", "nat", "status", "ticket"]);
  const { q: query, project: projectFilter, status: statusFilter } = state.values;
  const options = useTableOptions("firewall", {
    direction: t("Chiều", "Direction"), source: "Source", destination: "Destination", port: "Port / Proto",
    nat: "NAT", status: t("Trạng thái", "Status"), ticket: "Ticket",
  }, state);
  const [editing, setEditing] = useState<FirewallRow | null | "new">(null);

  const activeProject = scope || projectFilter;
  const canEditShared = can("networks.edit") || can("servers.edit");
  const editable = canEditShared || canEditServers(activeProject || undefined);

  const filtered = useMemo(() => {
    return (rules.data ?? []).filter((r) => {
      if (activeProject && r.project_id !== activeProject) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (query.trim() && !matches(query, r.project, r.project_name, r.source, r.destination, r.port, r.nat_public, r.nat_private, r.ticket, r.requester, r.note)) {
        return false;
      }
      return true;
    });
  }, [rules.data, activeProject, statusFilter, query]);

  const { sorted, sort, toggle: toggleSort } = useSort(
    filtered,
    (r, key: "project" | "direction" | "source" | "destination" | "port" | "nat" | "status" | "ticket") => {
      switch (key) {
        case "project":
          return r.project ?? "";
        case "direction":
          return r.direction;
        case "source":
          return r.source;
        case "destination":
          return r.destination;
        case "port":
          return r.port;
        case "nat":
          return r.nat_public || r.nat_private;
        case "status":
          return r.status;
        case "ticket":
          return r.ticket;
      }
    },
    null,
    state.control,
  );
  const paged = usePagination(sorted, 25, state.pagination);

  const exportUrl = () => {
    const params = new URLSearchParams();
    if (activeProject) params.set("project_id", activeProject);
    if (statusFilter) params.set("status", statusFilter);
    const qs = params.toString();
    return `/api/v1/firewall/export${qs ? `?${qs}` : ""}`;
  };

  return (
    <Panel className="panel--fill">
      <div className="cluster">
        <div className="flex-1">
          <h1>{t("Firewall & NAT Matrix", "Firewall & NAT Matrix")}</h1>
          <p className="text-muted">
            {t("Quản lý luật mở port, NAT Public ↔ Private và xuất phiếu Excel yêu cầu mở port.", "Manage firewall rules, Public ↔ Private NAT mappings, and export Excel port request forms.")}
          </p>
        </div>
        <a className="btn" href={exportUrl()} download="firewall-nat-matrix.xlsx">
          <Icon name="download" size={14} />
          {t("Xuất Excel phiếu mở port", "Export Excel")}
        </a>
        {editable && (
          <Button variant="primary" onClick={() => setEditing("new")}>
            <Icon name="plus" size={14} />
            {t("Thêm luật", "Add rule")}
          </Button>
        )}
      </div>

      <div className="cluster">
        <SearchInput
          className="!w-[240px]"
          aria-label={t("Tìm luật", "Search rules")}
          placeholder={t("Source, Dest, Port, NAT, Ticket…", "Source, Dest, Port, NAT, Ticket…")}
          value={query}
          onSearch={(q) => state.update({ q })}
        />
        {!scope && (
          <Dropdown
            className="!w-[180px]"
            value={projectFilter}
            options={[
              { value: "", label: t("Mọi dự án", "All projects") },
              ...(projects.data ?? []).map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` })),
            ]}
            onChange={(next) => {
              state.update({ project: next });
            }}
          />
        )}
        <Dropdown
          className="!w-[150px]"
          value={statusFilter}
          options={[
            { value: "", label: t("Mọi trạng thái", "All statuses") },
            { value: "draft", label: t("Nháp", "Draft") },
            { value: "pending", label: t("Chờ duyệt", "Pending") },
            { value: "active", label: t("Đã mở", "Active") },
            { value: "closed", label: t("Đã đóng", "Closed") },
          ]}
          onChange={(next) => {
            state.update({ status: next });
          }}
        />
        {(query || projectFilter || statusFilter) && (
          <button
            type="button"
            className="link"
            onClick={() => {
              state.update({ q: "", project: "", status: "" });
            }}
          >
            {t("Xóa lọc", "Clear")}
          </button>
        )}
        <span className="flex-1" />
        <span className="text-[12.5px] text-muted">{t(`${filtered.length} luật`, `${filtered.length} rules`)}</span>
        {options.menu}
      </div>

      <Loaded query={rules} skeleton="table">
        {() =>
          filtered.length ? (
            <>
              <div className="table-scroll scroll-hover">
                <table style={options.style} className={`table min-w-[920px] ${options.className}`}>
                  <thead>
                    <tr>
                      <SortTh col="project" sort={sort} onSort={toggleSort} className="w-[9%]">{t("Dự án", "Project")}</SortTh>
                      {options.show("direction") && <SortTh col="direction" sort={sort} onSort={toggleSort} className="w-[14%]">{t("Chiều", "Dir")}</SortTh>}
                      {options.show("source") && <SortTh col="source" sort={sort} onSort={toggleSort} className="col-flex w-[14%]">Source</SortTh>}
                      {options.show("destination") && <SortTh col="destination" sort={sort} onSort={toggleSort} className="col-flex w-[14%]">Destination</SortTh>}
                      {options.show("port") && <SortTh col="port" sort={sort} onSort={toggleSort} className="w-[11.5%]">Port / Proto</SortTh>}
                      {options.show("nat") && <SortTh col="nat" sort={sort} onSort={toggleSort} className="col-flex w-[10%]">NAT</SortTh>}
                      {options.show("status") && <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[12%]">{t("Trạng thái", "Status")}</SortTh>}
                      {options.show("ticket") && <SortTh col="ticket" sort={sort} onSort={toggleSort} className="w-[8%]">Ticket</SortTh>}
                      {editable && <th className="w-[74px]" aria-label={t("Thao tác", "Actions")} />}
                    </tr>
                  </thead>
                  <tbody>
                    {paged.items.map((r) => {
                      const [vi, en, tone] = STATUS_META[r.status];
                      return (
                        <tr key={r.id}>
                          <td>
                            {r.project_id ? (
                              <Link className="link font-medium" to={`/projects/${r.project_id}`}>
                                {r.project}
                              </Link>
                            ) : (
                              <span className="text-muted">{t("Chung", "Shared")}</span>
                            )}
                          </td>
                          {options.show("direction") && <td>
                            <span className="tag">
                              {DIR_LABELS[r.direction]} · {r.action.toUpperCase()}
                            </span>
                          </td>}
                          {options.show("source") && <td className="mono">{r.source}</td>}
                          {options.show("destination") && <td className="mono">{r.destination}</td>}
                          {options.show("port") && <td className="mono">
                            {r.port || "any"} <span className="text-muted">{r.protocol.toUpperCase()}</span>
                          </td>}
                          {options.show("nat") && <td className="mono text-[12px]">
                            {r.nat_public || r.nat_private ? `${r.nat_public || "—"} → ${r.nat_private || "—"}` : <span className="text-muted">—</span>}
                          </td>}
                          {options.show("status") && <td>
                            <Status tone={tone}>{t(vi, en)}</Status>
                          </td>}
                          {options.show("ticket") && <td className="mono text-muted">{r.ticket || "—"}</td>}
                          {editable && (
                            <td className="text-right">
                              {(canEditShared || (r.project_id && canEditServers(r.project_id))) && (
                                <div className="inline-flex items-center gap-1">
                                  <Button small variant="quiet" onClick={() => setEditing(r)} title={t("Sửa", "Edit")}>
                                    <Icon name="edit" size={13} />
                                  </Button>
                                  <Button
                                    small
                                    variant="quiet"
                                    aria-label={t(`Xóa luật ${r.source} → ${r.destination}`, `Delete rule ${r.source} → ${r.destination}`)}
                                    onClick={() => remove({ id: r.id, path: `/firewall/${r.id}`, name: t(`luật ${r.source} → ${r.destination}`, `rule ${r.source} → ${r.destination}`) })}
                                  >
                                    <Icon name="trash" size={13} />
                                  </Button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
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
                unit={t("luật", "rules")}
              />
            </>
          ) : (
            <Empty title={t("Chưa có luật Firewall / NAT nào", "No firewall or NAT rules yet")}>
              <span>{t("Thêm luật mở port hoặc NAT để lưu vết và xuất phiếu Excel yêu cầu mở port.", "Add firewall or NAT rules to track policy changes and export Excel request forms.")}</span>
            </Empty>
          )
        }
      </Loaded>

      {editing && (
        <FirewallDialog
          record={editing === "new" ? null : editing}
          defaultProjectId={activeProject || undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </Panel>
  );
}

export function FirewallDialog({
  record,
  defaultProjectId,
  onClose,
}: {
  record: FirewallRow | null;
  defaultProjectId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const projects = useProjects();
  const servers = useServers();
  const { can, canEditServers } = useMe();
  const canEditShared = can("servers.edit") || can("networks.edit");
  const [projectId, setProjectId] = useState(record?.project_id ?? defaultProjectId ?? "");
  const [direction, setDirection] = useState<FirewallRow["direction"]>(record?.direction ?? "inbound");
  const [action, setAction] = useState<FirewallRow["action"]>(record?.action ?? "allow");
  const [protocol, setProtocol] = useState<FirewallRow["protocol"]>(record?.protocol ?? "tcp");
  const [status, setStatus] = useState<FirewallRow["status"]>(record?.status ?? "pending");
  const [source, setSource] = useState(record?.source ?? "");
  const [destination, setDestination] = useState(record?.destination ?? "");

  const projectVpcs = useKept(useQuery({
    queryKey: ["project-vpcs", projectId],
    queryFn: () => api<ProjectVpc[]>("GET", `/projects/${projectId}/vpcs`),
    enabled: !!projectId,
  }));
  const projectSgs = useKept(useQuery({
    queryKey: ["project-sgs", projectId],
    queryFn: () => api<ProjectSecurityGroup[]>("GET", `/projects/${projectId}/security-groups`),
    enabled: !!projectId,
  }));

  const endpointOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [{ value: "0.0.0.0/0", label: "Any (0.0.0.0/0)" }];
    for (const v of projectVpcs.data ?? []) {
      if (v.cidr) opts.push({ value: `${v.name} (${v.cidr})`, label: `VPC: ${v.name} (${v.cidr})` });
    }
    for (const sg of projectSgs.data ?? []) {
      opts.push({ value: sg.name, label: `SG: ${sg.name}` });
    }
    for (const s of (servers.data ?? []).filter((x) => !projectId || x.project_id === projectId)) {
      if (s.primary_ip) opts.push({ value: `${s.name} (${s.primary_ip})`, label: `Server: ${s.name} (${s.primary_ip})` });
      if (s.vip_ip) opts.push({ value: `VIP ${s.vip_ip}`, label: `VIP: ${s.vip_ip} (${s.name})` });
      for (const ip of s.elastic_ip.split(", ").filter(Boolean)) opts.push({ value: ip, label: `Elastic IP: ${ip} (${s.name})` });
    }
    opts.push({ value: "__custom__", label: t("Nhập IP / CIDR khác…", "Custom IP / CIDR…") });
    return opts;
  }, [projectVpcs.data, projectSgs.data, servers.data, projectId, t]);

  const knownEndpoints = useMemo(() => new Set(endpointOptions.filter((o) => o.value !== "__custom__").map((o) => o.value)), [endpointOptions]);
  const srcCustom = !knownEndpoints.has(source);
  const dstCustom = !knownEndpoints.has(destination);

  return (
    <Dialog title={record ? t("Sửa luật Firewall / NAT", "Edit Firewall / NAT Rule") : t("Thêm luật Firewall / NAT", "Add Firewall / NAT Rule")} wide onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          if (!canEditShared && !projectId) throw new Error(t("Hãy chọn dự án.", "Select a project."));
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: FirewallInput = {
            project_id: projectId || null,
            direction,
            action,
            source: source.trim(),
            destination: destination.trim(),
            port: text("port"),
            protocol,
            nat_public: text("nat_public"),
            nat_private: text("nat_private"),
            status,
            ticket: text("ticket"),
            requester: text("requester"),
            note: text("note"),
          };
          if (record) {
            await api("PATCH", `/firewall/${record.id}`, { ...body, version: record.version });
          } else {
            await api("POST", "/firewall", body);
          }
          await refresh();
          toast(t("Đã lưu luật Firewall", "Saved firewall rule"));
          onClose();
        }}
      >
        <div className="form-grid">
          <div className="form-field">
            <label>{t("Dự án", "Project")}</label>
            <Dropdown
              value={projectId}
              options={[
                { value: "", label: canEditShared ? t("Chung / Hạ tầng", "Shared / Infra") : t("Chọn dự án", "Select project") },
                ...(projects.data ?? [])
                  .filter((p) => (canEditShared || canEditServers(p.id)) && (!p.archived || p.id === record?.project_id))
                  .map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` })),
              ]}
              onChange={setProjectId}
            />
          </div>
          <div className="form-field">
            <label>{t("Chiều & Hành động", "Direction & Action")}</label>
            <div className="flex gap-2">
              <Dropdown
                className="flex-1"
                value={direction}
                options={[
                  { value: "inbound", label: "Inbound" },
                  { value: "outbound", label: "Outbound" },
                  { value: "internal", label: "Internal" },
                ]}
                onChange={(v) => setDirection(v as FirewallRow["direction"])}
              />
              <Dropdown
                className="!w-[100px]"
                value={action}
                options={[
                  { value: "allow", label: "ALLOW" },
                  { value: "deny", label: "DENY" },
                ]}
                onChange={(v) => setAction(v as FirewallRow["action"])}
              />
            </div>
          </div>
          <div className="form-field">
            <label>Source (Server / VPC / SG / IP)</label>
            <Dropdown
              value={srcCustom ? "__custom__" : source}
              options={endpointOptions}
              onChange={(v) => setSource(v === "__custom__" ? "" : v)}
            />
            {srcCustom && (
              <input className="input mono mt-1.5" placeholder="Any / 10.20.10.0/24" value={source} onChange={(e) => setSource(e.target.value)} required />
            )}
          </div>
          <div className="form-field">
            <label>Destination (Server / VPC / SG / IP)</label>
            <Dropdown
              value={dstCustom ? "__custom__" : destination}
              options={endpointOptions}
              onChange={(v) => setDestination(v === "__custom__" ? "" : v)}
            />
            {dstCustom && (
              <input className="input mono mt-1.5" placeholder="10.20.20.100" value={destination} onChange={(e) => setDestination(e.target.value)} required />
            )}
          </div>
          <Field label="Port" name="port" className="mono" defaultValue={record?.port} placeholder="443, 8443" />
          <div className="form-field">
            <label>Protocol</label>
            <Dropdown
              value={protocol}
              options={[
                { value: "tcp", label: "TCP" },
                { value: "udp", label: "UDP" },
                { value: "tcp/udp", label: "TCP/UDP" },
                { value: "icmp", label: "ICMP" },
                { value: "any", label: "ANY" },
              ]}
              onChange={(v) => setProtocol(v as FirewallRow["protocol"])}
            />
          </div>
          <Field label="NAT Public IP" name="nat_public" className="mono" defaultValue={record?.nat_public} placeholder="203.0.113.10" />
          <Field label="NAT Private IP" name="nat_private" className="mono" defaultValue={record?.nat_private} placeholder="10.20.20.100" />
          <div className="form-field">
            <label>{t("Trạng thái", "Status")}</label>
            <Dropdown
              value={status}
              options={[
                { value: "draft", label: t("Nháp", "Draft") },
                { value: "pending", label: t("Chờ duyệt", "Pending") },
                { value: "active", label: t("Đã mở", "Active") },
                { value: "closed", label: t("Đã đóng", "Closed") },
              ]}
              onChange={(v) => setStatus(v as FirewallRow["status"])}
            />
          </div>
          <Field label={t("Mã Ticket", "Ticket ID")} name="ticket" className="mono" defaultValue={record?.ticket} placeholder="CHG-2026-0142" />
          <Field label={t("Người yêu cầu", "Requester")} name="requester" defaultValue={record?.requester} />
        </div>
        <TextField label={t("Mục đích / Ghi chú", "Purpose / Note")} name="note" rows={2} defaultValue={record?.note} />
      </Form>
    </Dialog>
  );
}

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { type Saved, useContacts, useNetworks, usePrefixes, useProjects, useRefresh, useServers } from "../api/queries";
import type { Contact, IpRow, Prefix } from "../api/types";
import { format, parse, range } from "../lib/ip";
import { useT } from "../lib/i18n";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { Icon } from "./Icon";
import { Picker } from "./Picker";
import { RecordDialog } from "./RecordDialog";
import { toast } from "./toast";
import { ActionButton, Button, CopyButton, Dialog, Dropdown, Field, Form, Pagination, Row, SelectField, SortTh, Status, usePagination, useSort } from "./ui";

/** Larger ranges are listed instead of drawn cell by cell. */
const MAX_CELLS = 1022;

export const ipUsedByLabel = (ip: IpRow, reserved: string) =>
  ip.server ?? ip.asset ?? (ip.contact ? (ip.contact_code ? `${ip.contact_code} · ${ip.contact}` : ip.contact) : reserved);

export function IpAddresses({
  prefix,
  network,
  ips,
  editable,
  allowStaffAssign = false,
  highlightProjectId,
  onEdit,
}: {
  prefix: Saved<Prefix>;
  network: string;
  ips: IpRow[];
  editable: boolean;
  allowStaffAssign?: boolean;
  highlightProjectId?: string;
  onEdit?: () => void;
}) {
  const t = useT();
  const { can } = useMe();
  const [scope] = useProjectScope();
  const servers = useServers();
  const refresh = useRefresh();
  const [selected, setSelected] = useState("");
  const [reserving, setReserving] = useState(false);
  const [assigningStaff, setAssigningStaff] = useState(false);
  const size = range(prefix.cidr);
  const byAddress = new Map(ips.map((ip) => [ip.address, ip]));
  const activeProject = highlightProjectId ?? scope;
  const mine = new Set((servers.data ?? []).filter((server) => activeProject && server.project_id === activeProject).map((server) => server.id));
  const ip = byAddress.get(selected);
  const drawn = size && size.usable <= MAX_CELLS ? Array.from({ length: size.usable }, (_, index) => format(size.first + index)) : null;

  return (
    <div className="swap flex flex-wrap items-start gap-x-8 gap-y-6">
      <section className="min-w-0 flex-[1_1_520px]">
        <div className="cluster !gap-x-4 pb-3">
          <h2>
            {prefix.note || network} <span className="mono !text-sm !font-normal">{prefix.cidr}</span>
          </h2>
          {prefix.gateway && (
            <span className="text-muted">
              gateway <span className="mono">{prefix.gateway}</span>
            </span>
          )}
          <span className="flex-1" />
          {editable && onEdit && (
            <Button small onClick={onEdit}>
              {t("Sửa dải", "Edit prefix")}
            </Button>
          )}
        </div>
        {drawn ? (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(36px,1fr))] gap-1">
              {drawn.map((address) => {
                const taken = byAddress.get(address);
                const gateway = address === prefix.gateway;
                const tip = `${address}: ${taken ? ipUsedByLabel(taken, t("Giữ chỗ", "Reserved")) : gateway ? "Gateway" : t("còn trống", "available")}`;
                const isMine = (taken?.server_id && mine.has(taken.server_id)) || (allowStaffAssign && taken?.used_by === "contact");
                return (
                  <button
                    key={address}
                    type="button"
                    className={`ip-cell mono ${taken || gateway ? "is-used" : ""} ${isMine ? "is-mine" : ""} ${
                      address === selected ? "is-selected" : ""
                    }`}
                    title={tip}
                    aria-label={tip}
                    onClick={() => setSelected(address)}
                  >
                    {(parse(address) ?? 0) % 256}
                  </button>
                );
              })}
            </div>
            <p className="pt-2.5 text-muted">
              {allowStaffAssign
                ? t("Đậm: IP nhân viên văn phòng. ", "Bold: office staff IP. ")
                : activeProject
                  ? t("Đậm: của dự án này. ", "Bold: this project. ")
                  : ""}
              {t("Xám: đang dùng. Trắng: còn trống.", "Gray: in use. White: available.")}
            </p>
          </>
        ) : (
          <IpTable ips={ips} editable={editable} />
        )}
      </section>
      {drawn && (
        <aside className="flex flex-[0_1_260px] flex-col gap-3" aria-live="polite">
          {!selected && (
            <p className="text-muted">
              {allowStaffAssign
                ? t("Bấm vào một ô để xem nhân viên đang dùng, hoặc gán IP trống cho nhân viên.", "Click a cell to inspect who uses it, or assign an available IP to staff.")
                : t("Bấm vào một ô để xem ai đang dùng, hoặc dùng IP đó cho server mới.", "Click a cell to see what uses it, or assign it to a new server.")}
            </p>
          )}
          {selected && (
            <div key={selected} className="swap flex flex-col gap-3">
              <div className="cluster justify-between">
                <span className="mono !text-lg">{selected}</span>
                <CopyButton small value={selected} />
              </div>
              {ip ? (
                <>
                  <Status tone={ip.used_by === "contact" ? "ok" : "off"}>
                    {ip.used_by === "reserved"
                      ? t("Đang giữ chỗ", "Reserved")
                      : ip.used_by === "contact"
                        ? t("Đã gán nhân viên", "Assigned to staff")
                        : t("Đang dùng", "In use")}
                  </Status>
                  <div>
                    {ip.server && <Row label="Server">{ip.server}</Row>}
                    {ip.project && <Row label={t("Dự án", "Project")}>{ip.project}</Row>}
                    {ip.asset && <Row label={t("Thiết bị", "Device")}>{ip.asset}</Row>}
                    {ip.contact && <Row label={t("Nhân viên", "Employee")}>{ip.contact}</Row>}
                    {ip.contact_code && (
                      <Row label={t("Mã NV", "Emp ID")} mono>
                        {ip.contact_code}
                      </Row>
                    )}
                    {ip.contact_department && <Row label={t("Phòng ban", "Department")}>{ip.contact_department}</Row>}
                    {ip.note && <Row label={t("Ghi chú", "Note")}>{ip.note}</Row>}
                  </div>
                  {ip.server_id && (
                    <Link className="btn" to={`/servers/${ip.server_id}`}>
                      {t("Mở chi tiết", "Open details")}
                    </Link>
                  )}
                  {ip.asset_id && can("assets.view") && (
                    <Link className="btn" to={`/assets/${ip.asset_id}`}>
                      {t("Mở thiết bị", "Open device")}
                    </Link>
                  )}
                  {(ip.used_by === "reserved" || ip.used_by === "contact") && editable && (
                    <ActionButton
                      action={async () => {
                        await api("DELETE", `/ips/${ip.id}`);
                        await refresh();
                        toast(t(`${ip.address} đã trống lại`, `${ip.address} is available again`));
                      }}
                    >
                      {ip.used_by === "contact" ? t("Thu hồi IP", "Release IP") : t("Bỏ giữ chỗ", "Release reservation")}
                    </ActionButton>
                  )}
                </>
              ) : selected === prefix.gateway ? (
                <Status tone="off">{t("Gateway của dải", "Prefix gateway")}</Status>
              ) : (
                <>
                  <Status tone="ok">{t("Còn trống", "Available")}</Status>
                  {allowStaffAssign && editable && (
                    <Button variant="primary" onClick={() => setAssigningStaff(true)}>
                      <Icon name="user" size={14} />
                      {t("Gán cho nhân viên", "Assign to staff")}
                    </Button>
                  )}
                  {can("servers.edit") && (
                    <Link className={allowStaffAssign ? "btn" : "btn btn--primary"} to={`/servers/new?ip=${selected}&network=${prefix.network_id}`}>
                      {t("Thêm server với IP này", "Add server with this IP")}
                    </Link>
                  )}
                  {editable && <Button onClick={() => setReserving(true)}>{t("Giữ chỗ", "Reserve")}</Button>}
                </>
              )}
            </div>
          )}
        </aside>
      )}
      {reserving && (
        <Dialog title={t(`Giữ chỗ ${selected}`, `Reserve ${selected}`)} onClose={() => setReserving(false)}>
          <Form
            submit={t("Giữ chỗ", "Reserve")}
            actions={<Button onClick={() => setReserving(false)}>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async ({ note = "" }) => {
              await api("POST", "/ips", { network_id: prefix.network_id, address: selected, note });
              await refresh();
              toast(t(`Đã giữ ${selected}`, `Reserved ${selected}`));
              setReserving(false);
            }}
          >
            <Field label={t("Để làm gì", "Purpose")} name="note" placeholder={t("vd: Máy in tầng 2", "e.g. 2nd floor printer")} required autoFocus />
          </Form>
        </Dialog>
      )}
      {assigningStaff && (
        <AssignEmployeeIpDialog
          initialNetworkId={prefix.network_id}
          initialPrefixId={prefix.id}
          initialAddress={selected}
          onClose={() => setAssigningStaff(false)}
        />
      )}
    </div>
  );
}

export function AssignEmployeeIpDialog({
  initialNetworkId,
  initialPrefixId,
  initialAddress = "",
  onClose,
}: {
  initialNetworkId?: string;
  initialPrefixId?: string;
  initialAddress?: string;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const contacts = useContacts();

  const officePrefixes = (prefixes.data ?? []).filter((p) => !p.project_id);
  const allPrefixes = officePrefixes.length ? officePrefixes : (prefixes.data ?? []);
  const [prefixId, setPrefixId] = useState(initialPrefixId || allPrefixes[0]?.id || "");
  const chosenPrefix = allPrefixes.find((p) => p.id === prefixId);
  const [networkId, setNetworkId] = useState(initialNetworkId || chosenPrefix?.network_id || networks.data?.[0]?.id || "");
  const [address, setAddress] = useState(initialAddress);
  const [contactId, setContactId] = useState("");
  const [note, setNote] = useState("");

  const freeIps = useQuery({
    queryKey: ["prefix-free", prefixId],
    queryFn: () => api<string[]>("GET", `/prefixes/${prefixId}/free`),
    enabled: !!prefixId && !initialAddress,
  });

  const people = (contacts.data ?? [])
    .filter((item) => item.active && item.kind === "person")
    .map((item) => ({
      id: item.id,
      name: item.employee_code ? `${item.employee_code} · ${item.name}` : item.name,
      detail: item.department || item.email,
    }));

  const addPerson = async (personName: string) => {
    const contact: Contact = { kind: "person", employee_code: "", name: personName, email: "", phone: "", department: "", active: true };
    const saved = await api<Saved<Contact>>("POST", "/contacts", contact);
    await contacts.refetch();
    return saved.id;
  };

  return (
    <Dialog title={t("Gán IP văn phòng cho nhân viên", "Assign office IP to employee")} onClose={onClose}>
      <Form
        submit={t("Gán IP", "Assign IP")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async () => {
          const targetNetwork = chosenPrefix?.network_id || networkId;
          await api("POST", "/ips", {
            network_id: targetNetwork,
            address: address.trim(),
            contact_id: contactId,
            note: note.trim(),
          });
          await refresh();
          toast(t(`Đã gán IP ${address.trim()}`, `Assigned IP ${address.trim()}`));
          onClose();
        }}
      >
        {!initialAddress && allPrefixes.length > 0 ? (
          <div className="form-field">
            <label>{t("Dải mạng văn phòng", "Office prefix")}</label>
            <Dropdown
              value={prefixId}
              options={allPrefixes.map((p) => ({
                value: p.id,
                label: `${p.cidr}${p.note ? ` — ${p.note}` : ""}`,
              }))}
              onChange={(next) => {
                setPrefixId(next);
                const found = allPrefixes.find((p) => p.id === next);
                if (found) setNetworkId(found.network_id);
              }}
            />
          </div>
        ) : !initialAddress ? (
          <div className="form-field">
            <label>{t("Vùng mạng", "Network")}</label>
            <Dropdown
              value={networkId}
              options={(networks.data ?? []).map((n) => ({ value: n.id, label: n.name }))}
              onChange={setNetworkId}
            />
          </div>
        ) : null}

        <div className="form-field">
          <label htmlFor="staff-ip">{t("Địa chỉ IP", "IP address")}</label>
          <input
            id="staff-ip"
            className="input mono"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="192.168.10.25"
            required
            readOnly={!!initialAddress}
          />
          {!initialAddress && freeIps.data && freeIps.data.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {freeIps.data.slice(0, 6).map((ip) => (
                <button
                  key={ip}
                  type="button"
                  className={`tag mono cursor-pointer ${address === ip ? "!border-accent !text-accent" : ""}`}
                  onClick={() => setAddress(ip)}
                >
                  {ip}
                </button>
              ))}
            </div>
          )}
        </div>

        <Picker
          label={t("Nhân viên", "Employee")}
          name="contact_id"
          required
          value={contactId}
          onChange={setContactId}
          options={people}
          onCreate={addPerson}
          placeholder={t("Tìm theo mã NV, tên hoặc phòng ban…", "Search by ID, name, or department…")}
        />

        <div className="form-field">
          <label htmlFor="staff-ip-note">{t("Ghi chú (thiết bị / vị trí)", "Note (device / desk)")}</label>
          <input
            id="staff-ip-note"
            className="input"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t("vd: PC bàn A12, Laptop Wi-Fi cố định", "e.g. Desk A12 PC, Static Wi-Fi")}
          />
        </div>
      </Form>
    </Dialog>
  );
}

export function PrefixDialog({
  record,
  defaultNetworkId,
  fixedProjectId,
  onClose,
}: {
  record: Saved<Prefix> | null;
  defaultNetworkId?: string;
  fixedProjectId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const networks = useNetworks();
  const projects = useProjects();
  return (
    <RecordDialog<Prefix>
      path="prefixes"
      title={record ? t("Sửa dải mạng", "Edit prefix") : t("Thêm dải mạng", "Add prefix")}
      record={record}
      onClose={onClose}
      toInput={({ network_id = "", project_id = "", cidr = "", vlan, gateway, note = "" }) => ({
        network_id,
        project_id: fixedProjectId ?? (project_id || null),
        cidr,
        vlan: vlan ? Number(vlan) : null,
        gateway: gateway?.trim() || null,
        note,
      })}
    >
      <SelectField label={t("Vùng mạng", "Network")} name="network_id" defaultValue={record?.network_id ?? defaultNetworkId ?? networks.data?.[0]?.id} required>
        {networks.data?.map((network) => (
          <option key={network.id} value={network.id}>
            {network.name}
          </option>
        ))}
      </SelectField>
      {!fixedProjectId && (
        <SelectField
          label={t("Phạm vi sử dụng", "Scope")}
          name="project_id"
          defaultValue={record?.project_id ?? ""}
          hint={t("Để trống nếu là dải IP văn phòng / dùng chung.", "Leave empty for office / shared prefixes.")}
        >
          <option value="">{t("Văn phòng / Dùng chung", "Office / Shared")}</option>
          {(projects.data ?? [])
            .filter((p) => !p.archived || p.id === record?.project_id)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
        </SelectField>
      )}
      <Field label={t("Dải IP", "CIDR")} name="cidr" className="mono" defaultValue={record?.cidr} placeholder="10.20.20.0/24" required autoFocus />
      <Field label={t("Tên", "Name")} name="note" defaultValue={record?.note} placeholder={t("vd: LAN ứng dụng, Wi-Fi tầng 3", "e.g. App LAN, Floor 3 Wi-Fi")} />
      <div className="form-grid">
        <Field label="VLAN" name="vlan" type="number" min={1} max={4094} defaultValue={record?.vlan ?? ""} />
        <Field label="Gateway" name="gateway" className="mono" defaultValue={record?.gateway ?? ""} placeholder="10.20.20.1" />
      </div>
    </RecordDialog>
  );
}

export function IpTable({ ips, editable = false }: { ips: IpRow[]; editable?: boolean }) {
  const t = useT();
  const refresh = useRefresh();
  const { sorted, sort, toggle: toggleSort } = useSort(
    ips,
    (ip, key: "address" | "used" | "project" | "note") => {
      switch (key) {
        case "address":
          return ip.address;
        case "used":
          return ip.server ?? ipUsedByLabel(ip, t("Giữ chỗ", "Reserved"));
        case "project":
          return ip.project ?? ip.contact_department;
        case "note":
          return ip.note;
      }
    },
  );
  const paged = usePagination(sorted, 25);
  if (!ips.length) return <p className="text-muted">{t("Chưa có IP nào đang dùng.", "No IPs in use yet.")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="table-scroll scroll-hover max-h-96">
        <table className="table">
          <thead>
            <tr>
              <SortTh col="address" sort={sort} onSort={toggleSort} className="w-[20%]">IP</SortTh>
              <SortTh col="used" sort={sort} onSort={toggleSort}>{t("Dùng cho", "Used by")}</SortTh>
              <SortTh col="project" sort={sort} onSort={toggleSort}>{t("Dự án / Phòng ban", "Project / Dept")}</SortTh>
              <SortTh col="note" sort={sort} onSort={toggleSort}>{t("Ghi chú", "Note")}</SortTh>
              {editable && <th className="w-[90px]" />}
            </tr>
          </thead>
          <tbody>
            {paged.items.map((ip) => (
              <tr key={ip.id}>
                <th className="mono">{ip.address}</th>
                <td>
                  {ip.server_id ? (
                    <Link className="link" to={`/servers/${ip.server_id}`}>
                      {ip.server}
                    </Link>
                  ) : ip.asset_id ? (
                    <Link className="link" to={`/assets/${ip.asset_id}`}>
                      {ip.asset}
                    </Link>
                  ) : (
                    ipUsedByLabel(ip, t("Giữ chỗ", "Reserved"))
                  )}
                </td>
                <td>{ip.project ?? ip.contact_department}</td>
                <td>{ip.note}</td>
                {editable && (
                  <td className="text-right">
                    {(ip.used_by === "reserved" || ip.used_by === "contact") && (
                      <ActionButton
                        small
                        variant="quiet"
                        action={async () => {
                          await api("DELETE", `/ips/${ip.id}`);
                          await refresh();
                          toast(t(`Đã thu hồi ${ip.address}`, `Released ${ip.address}`));
                        }}
                      >
                        {t("Thu hồi", "Release")}
                      </ActionButton>
                    )}
                  </td>
                )}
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
        unit="IP"
      />
    </div>
  );
}

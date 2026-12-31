import { personLabel } from "../lib/people";
import { useMemo, useState } from "react";
import { exportReport } from "../api/client";
import { type Saved, useInternetLinks, useIps, useNetworks, usePrefixes, useProjects } from "../api/queries";
import type { InternetLink, IpRow, Network, Prefix } from "../api/types";
import { Icon } from "../components/Icon";
import { AssignEmployeeIpDialog, IpAddresses, IpTable, PrefixDialog, isInactiveStaffIp, isProjectNetwork } from "../components/IpWidgets";
import { RecordDialog } from "../components/RecordDialog";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, Field, Loaded, Pagination, Panel, SortTh, Status, usePagination, useSort } from "../components/ui";
import { useUndoDelete } from "../components/undoDelete";
import { matches, number } from "../lib/format";
import { useT } from "../lib/i18n";
import { contains, range } from "../lib/ip";
import { useMe } from "../me";

const FULL = 0.8;

type Editing =
  | { kind: "network"; record: Saved<Network> | null }
  | { kind: "prefix"; record: Saved<Prefix> | null }
  | { kind: "link"; record: Saved<InternetLink> | null };

export function Ip() {
  const t = useT();
  const { can } = useMe();
  const editable = can("networks.edit");
  const release = useUndoDelete();
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const projects = useProjects();
  const ips = useIps();
  const links = useInternetLinks();
  const [chosen, setChosen] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [assigningStaff, setAssigningStaff] = useState(false);
  const [query, setQuery] = useState("");
  const [staffQuery, setStaffQuery] = useState("");
  const [onlyInactiveStaff, setOnlyInactiveStaff] = useState(false);

  const officePrefixes = useMemo(() => (prefixes.data ?? []).filter((p) => !p.project_id), [prefixes.data]);
  const officeNetworks = useMemo(
    () => (networks.data ?? []).filter((n) => !isProjectNetwork(n, prefixes.data ?? [], projects.data ?? [])),
    [networks.data, prefixes.data, projects.data],
  );
  const officeNetworkIds = useMemo(() => new Set(officeNetworks.map((n) => n.id)), [officeNetworks]);

  const used = useMemo(() => {
    const map = new Map<string, IpRow[]>();
    for (const prefix of officePrefixes) {
      map.set(
        prefix.id,
        (ips.data ?? []).filter((ip) => ip.network_id === prefix.network_id && contains(prefix.cidr, ip.address)),
      );
    }
    return map;
  }, [officePrefixes, ips.data]);

  const covered = new Set([...used.values()].flat().map((ip) => ip.id));
  const loose = (ips.data ?? []).filter((ip) => !covered.has(ip.id) && ip.used_by !== "server" && officeNetworkIds.has(ip.network_id));
  const networkName = (id: string) => networks.data?.find((network) => network.id === id)?.name ?? "";

  const shown = officePrefixes.filter((prefix) =>
    matches(query, prefix.cidr, prefix.note, networkName(prefix.network_id), prefix.vlan ? `vlan ${prefix.vlan}` : ""),
  );

  const { sorted: sortedPrefixes, sort: prefixSort, toggle: togglePrefixSort } = useSort(
    shown,
    (prefix, key: "cidr" | "note" | "network" | "vlan" | "used" | "avail") => {
      const count = prefix.used;
      const usable = range(prefix.cidr)?.usable;
      switch (key) {
        case "cidr":
          return prefix.cidr;
        case "note":
          return prefix.note;
        case "network":
          return networkName(prefix.network_id);
        case "vlan":
          return prefix.vlan;
        case "used":
          return count;
        case "avail":
          return usable !== undefined ? usable - count : null;
      }
    },
  );
  const current = sortedPrefixes.find((prefix) => prefix.id === chosen) ?? sortedPrefixes[0];

  // Office employee IPs
  const allStaffIps = useMemo(() => (ips.data ?? []).filter((ip) => ip.used_by === "contact"), [ips.data]);
  const inactiveStaffCount = useMemo(() => allStaffIps.filter(isInactiveStaffIp).length, [allStaffIps]);
  const staffIps = useMemo(() => {
    let list = allStaffIps;
    if (onlyInactiveStaff) list = list.filter(isInactiveStaffIp);
    if (!staffQuery.trim()) return list;
    return list.filter((ip) => matches(staffQuery, ip.address, ip.network, ip.contact, ip.contact_account, ip.contact_code, ip.contact_department, ip.note));
  }, [allStaffIps, onlyInactiveStaff, staffQuery]);

  const { sorted: sortedStaffIps, sort: staffSort, toggle: toggleStaffSort } = useSort(
    staffIps,
    (ip, key: "address" | "network" | "code" | "contact" | "department" | "note") => {
      switch (key) {
        case "address":
          return ip.address;
        case "network":
          return ip.network;
        case "code":
          return ip.contact_code;
        case "contact":
          return personLabel(ip.contact_account, ip.contact);
        case "department":
          return ip.contact_department;
        case "note":
          return ip.note;
      }
    },
  );
  const staffPaged = usePagination(sortedStaffIps, 15);

  const exportOfficeIps = () =>
    exportReport(
      {
        format: "xlsx",
        ids: (ips.data ?? []).map((ip) => ip.id),
        definition: {
          dataset: "ips",
          columns: [
            { field: "address", title: "IP" },
            { field: "network", title: t("Vùng mạng", "Network") },
            { field: "prefix", title: t("Dải IP", "Prefix") },
            { field: "used_by", title: t("Loại", "Used by") },
            { field: "server", title: "Server" },
            { field: "asset", title: t("Thiết bị", "Device") },
            { field: "note", title: t("Ghi chú", "Note") },
          ],
          filters: [],
          split_by: null,
        },
      },
      t("Danh sách IP văn phòng", "Office IP list"),
    ).then(
      () => toast(t("Đã xuất file Excel IP", "Exported IP Excel")),
      (error: Error) => toast(error.message),
    );

  return (
    <Panel className="!gap-5 !px-6 !py-5">
      <div className="cluster">
        <div className="flex-1">
          <h1>{t("IP Văn phòng & Hạ tầng chung", "Office & Shared IPs")}</h1>
          <p className="text-muted">
            {ips.data &&
              t(
                `${number(allStaffIps.length)} IP nhân viên${inactiveStaffCount ? ` (${inactiveStaffCount} đã nghỉ chưa thu hồi)` : ""} · ${officePrefixes.length} dải mạng văn phòng (dải IP riêng của từng dự án nằm trong Cài đặt dự án)`,
                `${number(allStaffIps.length)} staff IPs${inactiveStaffCount ? ` (${inactiveStaffCount} inactive unreleased)` : ""} · ${officePrefixes.length} office prefixes (project prefixes live inside Project Settings)`,
              )}
          </p>
        </div>
        {can("networks.view") && <ActionButton action={exportOfficeIps}>
          <Icon name="download" size={14} />
          {t("Xuất Excel", "Export Excel")}
        </ActionButton>}
        {editable && (
          <>
            <Button variant="primary" disabled={!officeNetworks.length} onClick={() => setAssigningStaff(true)}>
              <Icon name="user" size={14} />
              {t("Gán IP nhân viên", "Assign staff IP")}
            </Button>
            <Button onClick={() => setEditing({ kind: "network", record: null })}>{t("Thêm vùng mạng", "Add network")}</Button>
            <Button disabled={!officeNetworks.length} onClick={() => setEditing({ kind: "prefix", record: null })}>
              <Icon name="plus" size={14} />
              {t("Thêm dải mạng", "Add prefix")}
            </Button>
          </>
        )}
      </div>

      <div className="cluster">
        <h2 className="min-w-[180px] flex-1 text-[15px] font-semibold">
          {t("Dải mạng văn phòng / dùng chung", "Office / shared prefixes")}
        </h2>
        <input
          className="input !w-[240px]"
          type="search"
          aria-label={t("Lọc dải mạng", "Filter prefixes")}
          placeholder={t("Dải IP, tên hoặc VLAN", "CIDR, name, or VLAN")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <Loaded query={prefixes} skeleton="table">
        {() =>
          shown.length ? (
            <div className="overflow-x-auto">
              <table className="table min-w-[740px]">
                <thead>
                  <tr>
                    <SortTh col="cidr" sort={prefixSort} onSort={togglePrefixSort} className="w-[16%] max-[760px]:!w-[21%]">{t("Dải mạng", "Prefix")}</SortTh>
                    <SortTh col="note" sort={prefixSort} onSort={togglePrefixSort}>{t("Tên", "Name")}</SortTh>
                    <SortTh col="network" sort={prefixSort} onSort={togglePrefixSort} className="w-[15%]">{t("Vùng mạng", "Network")}</SortTh>
                    <SortTh col="vlan" sort={prefixSort} onSort={togglePrefixSort} className="w-[8%]">VLAN</SortTh>
                    <SortTh col="used" sort={prefixSort} onSort={togglePrefixSort} className="w-[24%]">{t("Đã dùng", "Used")}</SortTh>
                    <SortTh col="avail" sort={prefixSort} onSort={togglePrefixSort} className="w-[11%]">{t("Còn trống", "Available")}</SortTh>
                    <th className="w-[10%]">
                      <span className="sr-only">{t("Cảnh báo", "Warning")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedPrefixes.map((prefix) => {
                    const prefixIps = used.get(prefix.id) ?? [];
                    const count = prefix.used;
                    const prefixInactive = prefixIps.filter(isInactiveStaffIp).length;
                    const usable = range(prefix.cidr)?.usable;
                    const share = usable ? count / usable : 0;
                    return (
                      <tr
                        key={prefix.id}
                        data-href=""
                        className={prefix.id === current?.id ? "is-selected" : ""}
                        onClick={() => setChosen(prefix.id)}
                      >
                        <th>
                          <button type="button" className="mono cursor-pointer !font-medium">
                            {prefix.cidr}
                          </button>
                        </th>
                        <td title={prefix.note}>{prefix.note}</td>
                        <td>{networkName(prefix.network_id)}</td>
                        <td className="mono">{prefix.vlan}</td>
                        <td>
                          <span className="flex items-center gap-2.5">
                            <span className={`meter flex-1 ${share >= FULL ? "meter--high" : ""}`}>
                              <i style={{ width: `${Math.min(100, share * 100)}%` }} />
                            </span>
                            <span className="w-[74px] tabular-nums">
                              {count}
                              {usable !== undefined && ` / ${number(usable)}`}
                            </span>
                          </span>
                        </td>
                        <td className="tabular-nums">{usable !== undefined && number(usable - count)}</td>
                        <td>
                          {prefixInactive > 0 ? (
                            <Status tone="warn">{t(`${prefixInactive} đã nghỉ`, `${prefixInactive} inactive`)}</Status>
                          ) : share >= FULL ? (
                            <Status tone="warn">{t("Gần đầy", "Nearly full")}</Status>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : query ? (
            <Empty title={t("Không có dải mạng nào khớp", "No matching prefixes")}>
              <Button onClick={() => setQuery("")}>{t("Xóa bộ lọc", "Clear filter")}</Button>
            </Empty>
          ) : (
            <Empty title={t("Chưa có dải mạng văn phòng", "No office prefixes yet")}>
              {editable && (
                <span>
                  {t(
                    'Tạo vùng mạng trước, ví dụ "Văn phòng". Sau đó thêm từng dải IP để thấy IP trống và gán cho nhân viên.',
                    'Create a network first, e.g. "Office". Then add IP prefixes to see available addresses and assign them to staff.',
                  )}
                </span>
              )}
            </Empty>
          )
        }
      </Loaded>

      {current && ips.data && (
        <IpAddresses
          key={current.id}
          prefix={current}
          network={networkName(current.network_id)}
          ips={used.get(current.id) ?? []}
          editable={editable}
          allowStaffAssign
          onEdit={() => setEditing({ kind: "prefix", record: current })}
        />
      )}

      {can("networks.view") && <section className="flex flex-col gap-3 rounded-lg border border-border bg-subtle p-4">
        <div className="cluster">
          <div className="flex-1">
            <h2 className="text-[15px] font-semibold">
              {t("IP văn phòng gắn với nhân viên", "Office IPs assigned to staff")}{" "}
              <span className="font-normal text-muted">({staffIps.length})</span>
            </h2>
            <p className="text-[12.5px] text-muted">
              {t("Tra cứu, lọc nhanh theo IP / mã NV / tên / phòng ban hoặc thu hồi IP tĩnh đã cấp cho nhân viên.", "Search and filter by IP, employee ID, name, or department, or release assigned staff IPs.")}
            </p>
          </div>
          {inactiveStaffCount > 0 && (
            <Button
              small
              active={onlyInactiveStaff}
              onClick={() => {
                setOnlyInactiveStaff((v) => !v);
                staffPaged.setPage(0);
              }}
            >
              <Icon name="warning" size={13} className="text-warn" />
              {t(`Đã nghỉ · chưa thu hồi (${inactiveStaffCount})`, `Inactive · unreleased (${inactiveStaffCount})`)}
            </Button>
          )}
          <input
            className="input !w-[240px]"
            type="search"
            aria-label={t("Tìm IP nhân viên", "Search staff IPs")}
            placeholder={t("IP, mã NV, tên nhân viên, phòng ban…", "IP, emp ID, name, department…")}
            value={staffQuery}
            onChange={(event) => {
              setStaffQuery(event.target.value);
              staffPaged.setPage(0);
            }}
          />
        </div>
        {sortedStaffIps.length > 0 ? (
          <>
            <div className="table-scroll !flex-none max-h-[420px] rounded-md border border-border bg-surface">
              <table className="table min-w-[680px]">
                <thead>
                  <tr>
                    <SortTh col="address" sort={staffSort} onSort={toggleStaffSort} className="w-[15%]">IP</SortTh>
                    <SortTh col="network" sort={staffSort} onSort={toggleStaffSort} className="w-[14%]">{t("Vùng mạng", "Network")}</SortTh>
                    <SortTh col="code" sort={staffSort} onSort={toggleStaffSort} className="w-[11%]">{t("Mã NV", "Emp ID")}</SortTh>
                    <SortTh col="contact" sort={staffSort} onSort={toggleStaffSort} className="w-[26%]">{t("Nhân viên", "Employee")}</SortTh>
                    <SortTh col="department" sort={staffSort} onSort={toggleStaffSort} className="w-[14%]">{t("Phòng ban", "Department")}</SortTh>
                    <SortTh col="note" sort={staffSort} onSort={toggleStaffSort}>{t("Ghi chú", "Note")}</SortTh>
                    {editable && <th className="w-[96px]" />}
                  </tr>
                </thead>
                <tbody>
                  {staffPaged.items.map((ip) => {
                    const inactive = isInactiveStaffIp(ip);
                    return (
                      <tr key={ip.id} className={inactive ? "bg-[color-mix(in_srgb,var(--color-warn)_7%,var(--color-surface))]" : ""}>
                        <th className="mono">{ip.address}</th>
                        <td>{ip.network}</td>
                        <td className="mono text-muted">{ip.contact_code || "—"}</td>
                        <td className="font-medium">
                          <span className="inline-flex max-w-full items-center gap-1.5">
                            <span className="truncate" title={ip.contact ?? undefined}>{personLabel(ip.contact_account, ip.contact)}</span>
                            {inactive && (
                              <span
                                className="inline-flex flex-none items-center gap-1 rounded border border-warn/40 bg-[color-mix(in_srgb,var(--color-warn)_14%,var(--color-surface))] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-warn"
                                title={t("Nhân viên đã nghỉ việc, IP chưa được thu hồi", "Employee is inactive, IP has not been released")}
                              >
                                {t("Đã nghỉ · chưa thu hồi", "Inactive · unreleased")}
                              </span>
                            )}
                          </span>
                        </td>
                        <td>{ip.contact_department || "—"}</td>
                        <td>{ip.note}</td>
                        {editable && (
                          <td className="text-right">
                            <Button
                              small
                              variant={inactive ? "danger" : "quiet"}
                              onClick={() => release({ id: ip.id, path: `/ips/${ip.id}`, name: `IP ${ip.address}`, release: true })}
                            >
                              {t("Thu hồi", "Release")}
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={staffPaged.page}
              pages={staffPaged.pages}
              pageSize={staffPaged.pageSize}
              total={staffPaged.total}
              start={staffPaged.start}
              end={staffPaged.end}
              onPage={staffPaged.setPage}
              onPageSize={staffPaged.setPageSize}
              unit="IP"
            />
          </>
        ) : (
          <p className="py-2 text-muted">
            {staffQuery
              ? t("Không tìm thấy IP nhân viên nào khớp.", "No matching employee IPs.")
              : t('Chưa có IP văn phòng nào gắn với nhân viên. Bấm "Gán IP nhân viên" hoặc chọn ô trống trong dải mạng bên trên.', 'No office IPs assigned to employees yet. Click "Assign staff IP" or pick an available cell above.')}
          </p>
        )}
      </section>}

      {loose.length > 0 && (
        <section>
          <h2>{t("IP chưa thuộc dải nào", "IPs outside any prefix")}</h2>
          <p className="pb-2 text-muted">{t("Thêm dải mạng tương ứng để thấy IP trống của dải đó.", "Add the corresponding prefix to see its available IPs.")}</p>
          <IpTable ips={loose} editable={editable} />
        </section>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-x-10 gap-y-6 border-t border-border pt-5">
          <section>
            <h2 className="pb-1">{t("Vùng mạng văn phòng", "Office networks")}</h2>
            <p className="pb-1 text-muted">
              {t(
                "Trong một vùng, mỗi IP chỉ dùng một lần. Các vùng mạng VPC riêng của dự án được quản lý trong mục Mạng & Cloud của từng dự án.",
                "Within a network, each IP is used once. Project VPC networks are managed inside each project's Cloud & Network tab.",
              )}
            </p>
            {officeNetworks.length > 0 ? (
              officeNetworks.map((network) => (
                <div key={network.id} className="field-row items-center">
                  <span className="!text-text">
                    {network.name} <span className="text-muted">{network.note}</span>
                  </span>
                  {editable ? (
                    <Button small onClick={() => setEditing({ kind: "network", record: network })}>
                      {t("Sửa", "Edit")}
                    </Button>
                  ) : (
                    <span />
                  )}
                </div>
              ))
            ) : (
              <p className="pt-1 text-muted">
                {t('Chưa có vùng mạng văn phòng nào. Bấm "Thêm vùng mạng" để tạo, ví dụ: "Văn phòng".', 'No office networks yet. Click "Add network" to create one, e.g. "Office".')}
              </p>
            )}
          </section>
          <section>
            <div className="cluster pb-1">
              <h2 className="flex-1">{t("Đường internet", "Internet links")}</h2>
              {editable && (
                <Button small onClick={() => setEditing({ kind: "link", record: null })}>
                  {t("Thêm", "Add")}
                </Button>
              )}
            </div>
            {links.data?.map((link) => (
              <div key={link.id} className="cluster border-b border-border py-2">
                <span className="min-w-0 flex-1">
                  <b>{link.name}</b> <span className="text-muted">{[link.provider, link.bandwidth].filter(Boolean).join(", ")}</span>
                  <br />
                  <span className="mono [overflow-wrap:anywhere]">{link.public_ips}</span>
                  {link.note && <span className="block text-muted">{link.note}</span>}
                </span>
                {editable && (
                  <Button small onClick={() => setEditing({ kind: "link", record: link })}>
                    {t("Sửa", "Edit")}
                  </Button>
                )}
              </div>
            ))}
            {links.data?.length === 0 && (
              <p className="text-muted">{t("Ghi lại nhà mạng, băng thông và IP public để tra khi mất mạng.", "Record ISP, bandwidth, and public IPs for quick lookup during an outage.")}</p>
            )}
          </section>
        </div>

      {editing?.kind === "network" && (
        <RecordDialog<Network>
          path="networks"
          title={editing.record ? t("Sửa vùng mạng", "Edit network") : t("Thêm vùng mạng", "Add network")}
          record={editing.record}
          onClose={() => setEditing(null)}
          toInput={({ name = "", note = "" }) => ({ name, note })}
        >
          <Field
            label={t("Tên", "Name")}
            name="name"
            defaultValue={editing.record?.name}
            placeholder={t("vd: Văn phòng, VPC production", "e.g. Office, Production VPC")}
            required
            maxLength={100}
            autoFocus
          />
          <Field label={t("Ghi chú", "Note")} name="note" defaultValue={editing.record?.note} />
        </RecordDialog>
      )}
      {editing?.kind === "prefix" && (
        <PrefixDialog
          record={editing.record}
          defaultNetworkId={current?.network_id}
          officeOnly
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === "link" && (
        <RecordDialog<InternetLink>
          path="internet-links"
          title={editing.record ? t("Sửa đường internet", "Edit internet link") : t("Thêm đường internet", "Add internet link")}
          record={editing.record}
          onClose={() => setEditing(null)}
          toInput={({ name = "", provider = "", public_ips = "", bandwidth = "", note = "" }) => ({ name, provider, public_ips, bandwidth, note })}
        >
          <Field label={t("Tên", "Name")} name="name" defaultValue={editing.record?.name} placeholder={t("vd: Đường chính", "e.g. Primary link")} required maxLength={100} autoFocus />
          <Field label={t("Nhà mạng", "ISP")} name="provider" defaultValue={editing.record?.provider} />
          <Field label={t("IP public", "Public IPs")} name="public_ips" className="mono" defaultValue={editing.record?.public_ips} placeholder="203.0.113.10" />
          <Field label={t("Băng thông", "Bandwidth")} name="bandwidth" defaultValue={editing.record?.bandwidth} placeholder={t("vd: 300 Mbps", "e.g. 300 Mbps")} />
          <Field
            label={t("Ghi chú", "Note")}
            name="note"
            defaultValue={editing.record?.note}
            hint={t("Đường nào ra internet qua đây, liên hệ khi mất mạng.", "Which traffic exits here, and who to contact during an outage.")}
          />
        </RecordDialog>
      )}
      {assigningStaff && (
        <AssignEmployeeIpDialog
          initialPrefixId={current?.id}
          initialNetworkId={current?.network_id}
          onClose={() => setAssigningStaff(false)}
        />
      )}
    </Panel>
  );
}

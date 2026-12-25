import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, exportReport } from "../api/client";
import { useContacts, useIssues, useRefresh, useServers } from "../api/queries";
import type { BulkChange, FileFormat, ServerRow } from "../api/types";
import { Picker } from "../components/Picker";
import { ServerPanel, ServerStatusLabel } from "../components/ServerPanel";
import { toast } from "../components/toast";
import { ActionButton, Button, Dialog, Empty, Form, Loaded, Popover, SelectField, order } from "../components/ui";
import { matches } from "../lib/format";
import { ENVIRONMENTS, SERVER_STATUS } from "../lib/labels";
import { usePreference, useProjectScope } from "../lib/store";
import { useMe } from "../me";

const PAGE = 50;
const COLUMNS = [
  ["vmid", "VMID"],
  ["proj", "Dự án"],
  ["func", "Chức năng"],
  ["env", "Môi trường"],
  ["bo", "BO"],
] as const;
const EXPORT_FIELDS = [
  ["name", "Tên"],
  ["primary_ip", "IP"],
  ["ips", "Tất cả IP"],
  ["ports", "Port"],
  ["vmid", "VMID"],
  ["source", "Nguồn"],
  ["project", "Mã dự án"],
  ["project_name", "Dự án"],
  ["role", "Chức năng"],
  ["environment", "Môi trường"],
  ["owner", "Owner"],
  ["bo", "BO"],
  ["status", "Trạng thái"],
  ["note", "Ghi chú"],
] as const;

export function Servers() {
  const { can } = useMe();
  const editable = can("servers.edit");
  const servers = useServers();
  const issues = useIssues();
  const [scope] = useProjectScope();
  const [params, setParams] = useSearchParams();
  const [hidden, setHidden] = usePreference("hidden-columns");
  const [grouped, setGrouped] = usePreference("group-servers");
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState("");
  const [bulk, setBulk] = useState<"owner_id" | "bo_id" | "status" | null>(null);

  // Filters live in the address, so a filtered list can be shared or reopened.
  const get = (key: string) => params.get(key) ?? "";
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setPage(0);
  };
  const filters = { q: get("q"), env: get("env"), status: get("status"), owner: get("owner"), issue: get("issue") };
  const filtered = Object.values(filters).some(Boolean);

  const troubled = useMemo(
    () => new Set((issues.data ?? []).filter((issue) => issue.entity === "server").map((issue) => issue.id)),
    [issues.data],
  );
  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const found = inScope.filter(
    (server) =>
      (!filters.env || server.environment === filters.env) &&
      // Retired servers stay out of the way until someone asks for them.
      (filters.status ? server.status === filters.status : server.status !== "retired" || !!filters.q) &&
      (!filters.owner || server.owner_id === filters.owner) &&
      (!filters.issue || troubled.has(server.id)) &&
      matches(filters.q, server.name, server.ips, server.vmid, server.owner, server.bo, server.role, server.note),
  );
  const group = grouped === "1" && !scope;
  if (group) found.sort((a, b) => a.project_name.localeCompare(b.project_name, "vi") || a.name.localeCompare(b.name, "vi"));
  const pages = Math.max(1, Math.ceil(found.length / PAGE));
  const at = Math.min(page, pages - 1);
  const rows = found.slice(at * PAGE, (at + 1) * PAGE);
  const owners = [...new Map(inScope.map((server) => [server.owner_id, server.owner]))].sort((a, b) => a[1].localeCompare(b[1], "vi"));
  const chosen = found.filter((server) => checked.has(server.id));
  const current = inScope.find((server) => server.id === selected);

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (!next.delete(id)) next.add(id);
    setChecked(next);
  };
  const save = (format: FileFormat, list: ServerRow[]) =>
    exportReport(
      {
        format,
        ids: list.map((server) => server.id),
        definition: {
          dataset: "servers",
          columns: EXPORT_FIELDS.map(([field, title]) => ({ field, title })),
          filters: [],
          split_by: null,
        },
      },
      "Danh sách server",
    ).then(() => toast(`Đã xuất ${list.length} server`));

  return (
    <>
      <div className="panel flex min-w-0 flex-[1_1_0] flex-col gap-3 px-4 py-3.5">
        <div className="cluster">
          <h1>Server</h1>
          <span className="flex-1 text-muted">{servers.data && `${found.length} server`}</span>
          {editable && (
            <Link className="btn" to="/import/servers">
              Nhập CSV
            </Link>
          )}
          <ActionButton disabled={!found.length} action={() => save("csv", found)}>
            CSV
          </ActionButton>
          <ActionButton disabled={!found.length} action={() => save("xlsx", found)}>
            Excel
          </ActionButton>
        </div>
        {chosen.length === 0 ? (
          <div className="cluster relative">
            <input
              className="input !w-[200px]"
              type="search"
              aria-label="Lọc trong bảng"
              placeholder="Tên, IP, VMID, owner"
              value={filters.q}
              onChange={(event) => set("q", event.target.value)}
            />
            <Select label="Mọi môi trường" value={filters.env} onChange={(value) => set("env", value)} options={Object.entries(ENVIRONMENTS)} />
            <Select
              label="Mọi trạng thái"
              value={filters.status}
              onChange={(value) => set("status", value)}
              options={Object.entries(SERVER_STATUS).map(([key, [name]]) => [key, name])}
            />
            <Select label="Mọi owner" value={filters.owner} onChange={(value) => set("owner", value)} options={owners} />
            <Button active={!!filters.issue} onClick={() => set("issue", filters.issue ? "" : "1")}>
              Cần xử lý
            </Button>
            {filtered && (
              <button type="button" className="link" onClick={() => setParams({}, { replace: true })}>
                Xóa bộ lọc
              </button>
            )}
            <div className="flex-1" />
            {!scope && (
              <Button active={group} onClick={() => setGrouped(group ? "" : "1")}>
                Nhóm theo dự án
              </Button>
            )}
            <Button className="hide-mobile" aria-expanded={columnsOpen} onClick={() => setColumnsOpen(!columnsOpen)}>
              Cột
            </Button>
            <Popover label="Cột hiển thị" open={columnsOpen} onClose={() => setColumnsOpen(false)} className="top-10 right-0 w-[190px]">
              {COLUMNS.map(([key, name]) => {
                const off = hidden.split(" ").includes(key);
                return (
                  <label key={key} className="list-item">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={!off}
                      onChange={() =>
                        setHidden((off ? hidden.split(" ").filter((item) => item !== key) : [...hidden.split(" "), key]).join(" ").trim())
                      }
                    />
                    {name}
                  </label>
                );
              })}
            </Popover>
          </div>
        ) : (
          <div className="cluster swap">
            <b className="mr-2">Đã chọn {chosen.length} server</b>
            <Button onClick={() => setBulk("owner_id")}>Gán owner</Button>
            <Button onClick={() => setBulk("bo_id")}>Gán BO</Button>
            <Button onClick={() => setBulk("status")}>Đổi trạng thái</Button>
            <ActionButton action={() => save("xlsx", chosen)}>Xuất dòng đã chọn</ActionButton>
            <Button variant="quiet" onClick={() => setChecked(new Set())}>
              Bỏ chọn
            </Button>
          </div>
        )}
        <Loaded query={servers}>
          {() =>
            rows.length ? (
              <div className="overflow-x-auto">
                <table
                  className={`table server-table ${current ? "is-compact" : ""} ${hidden
                    .split(" ")
                    .map((key) => key && `hide-${key}`)
                    .join(" ")}`}
                >
                  <thead>
                    <tr>
                      <th className="w-[34px] !pr-0 !text-clip">
                        {editable && (
                          <input
                            type="checkbox"
                            className="checkbox"
                            aria-label="Chọn tất cả kết quả"
                            checked={chosen.length === found.length}
                            onChange={() => setChecked(new Set(chosen.length === found.length ? [] : found.map((server) => server.id)))}
                          />
                        )}
                      </th>
                      <th className="w-[17%]">Tên</th>
                      <th className="w-[13%]">IP</th>
                      <th className="col-vmid w-[8%]">VMID</th>
                      <th className="col-proj w-[14%]">Dự án</th>
                      <th className="col-func w-[10%]">Chức năng</th>
                      <th className="col-env w-[9%]">Môi trường</th>
                      <th className="col-own w-[12%]">Owner</th>
                      <th className="col-bo w-[11%]">BO</th>
                      <th className="w-[10%]">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((server, index) => [
                      group && rows[index - 1]?.project_id !== server.project_id && (
                        <tr key={`${server.project_id}g`} className="group-row">
                          <td />
                          <th colSpan={9}>
                            <span className="group-name">
                              <b>{server.project_name}</b>{" "}
                              <span className="text-muted">{found.filter((item) => item.project_id === server.project_id).length} server</span>
                            </span>
                          </th>
                        </tr>
                      ),
                      <tr
                        key={server.id}
                        style={order(index)}
                        className={server.id === selected ? "is-selected" : ""}
                        onClick={() => setSelected(server.id === selected ? "" : server.id)}
                      >
                        <td className="!pr-0 !text-clip">
                          {editable && (
                            <input
                              type="checkbox"
                              className="checkbox"
                              aria-label={`Chọn ${server.name}`}
                              checked={checked.has(server.id)}
                              onClick={(event) => event.stopPropagation()}
                              onChange={() => toggle(server.id)}
                            />
                          )}
                        </td>
                        <th title={server.name}>
                          <button type="button" className="row-name">
                            {server.name}
                          </button>
                        </th>
                        <td className="mono" title={server.ips}>
                          {server.primary_ip}
                        </td>
                        <td className="mono col-vmid">{server.vmid}</td>
                        <td className="col-proj" title={server.project_name}>
                          {server.project_name}
                        </td>
                        <td className="col-func">{server.role}</td>
                        <td className="col-env">{ENVIRONMENTS[server.environment]}</td>
                        <td className="col-own" title={server.owner}>
                          {server.owner}
                        </td>
                        <td className="col-bo" title={server.bo}>
                          {server.bo}
                        </td>
                        <td>
                          <ServerStatusLabel server={server} />
                        </td>
                      </tr>,
                    ])}
                  </tbody>
                </table>
              </div>
            ) : filtered ? (
              <Empty title="Không có server nào khớp">
                <Button onClick={() => setParams({}, { replace: true })}>Xóa bộ lọc</Button>
              </Empty>
            ) : (
              <Empty title={scope ? "Dự án này chưa có server" : "Chưa có server nào"}>
                {editable && (
                  <>
                    <span>Thêm từng server, hoặc nhập cả danh sách từ file CSV.</span>
                    <div className="cluster justify-center">
                      <Link className="btn btn--primary" to="/servers/new">
                        Thêm server
                      </Link>
                      <Link className="btn" to="/import/servers">
                        Nhập CSV
                      </Link>
                    </div>
                  </>
                )}
              </Empty>
            )
          }
        </Loaded>
        {pages > 1 && (
          <div className="cluster mt-auto text-muted">
            <span className="flex-1">
              {at * PAGE + 1} đến {Math.min(found.length, (at + 1) * PAGE)} trong {found.length} server
            </span>
            <Button disabled={at === 0} onClick={() => setPage(at - 1)}>
              Trước
            </Button>
            <span>
              Trang {at + 1}/{pages}
            </span>
            <Button disabled={at === pages - 1} onClick={() => setPage(at + 1)}>
              Sau
            </Button>
          </div>
        )}
      </div>
      {current && (
        <ServerPanel
          key={current.id}
          server={current}
          issues={(issues.data ?? []).filter((issue) => issue.id === current.id)}
          onClose={() => setSelected("")}
        />
      )}
      {bulk && (
        <BulkDialog
          field={bulk}
          ids={chosen.map((server) => server.id)}
          onClose={() => setBulk(null)}
          onDone={() => {
            setBulk(null);
            setChecked(new Set());
          }}
        />
      )}
    </>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
}) {
  return (
    <select className="input !w-auto max-w-[190px]" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{label}</option>
      {options.map(([key, name]) => (
        <option key={key} value={key}>
          {name}
        </option>
      ))}
    </select>
  );
}

function BulkDialog({
  field,
  ids,
  onClose,
  onDone,
}: {
  field: "owner_id" | "bo_id" | "status";
  ids: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const contacts = useContacts();
  const refresh = useRefresh();
  const [contact, setContact] = useState("");
  const title = { owner_id: "Gán owner", bo_id: "Gán BO", status: "Đổi trạng thái" }[field];
  return (
    <Dialog title={`${title} cho ${ids.length} server`} onClose={onClose}>
      <Form
        submit="Áp dụng"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async (values) => {
          const change: BulkChange = { ids, [field]: field === "status" ? values.status : contact };
          await api("POST", "/servers/bulk", change);
          await refresh();
          toast(`Đã cập nhật ${ids.length} server`);
          onDone();
        }}
      >
        {field === "status" ? (
          <SelectField label="Trạng thái" name="status" hint="Server đã dừng vẫn giữ IP cho tới khi bạn thu hồi.">
            {Object.entries(SERVER_STATUS).map(([key, [name]]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </SelectField>
        ) : (
          <Picker
            label={field === "owner_id" ? "Owner" : "BO"}
            name={field}
            required
            value={contact}
            onChange={setContact}
            options={(contacts.data ?? []).filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, detail: item.email }))}
          />
        )}
      </Form>
    </Dialog>
  );
}

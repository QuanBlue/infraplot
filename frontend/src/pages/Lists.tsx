import { useState } from "react";
import { Link } from "react-router";
import { type Saved, useCatalog, useContacts } from "../api/queries";
import type { CatalogItem, CatalogKind, Contact, ContactKind } from "../api/types";
import { RecordDialog } from "../components/RecordDialog";
import { Button, Empty, Field, Loaded, Panel, SelectField, Status, Tabs, order } from "../components/ui";
import { matches } from "../lib/format";

const CATALOGS: Record<CatalogKind, [string, string, string]> = {
  source: ["Nguồn server", "Nơi tạo ra server và cấp VMID, ví dụ Proxmox, vCenter hoặc một cloud.", "vd: Proxmox"],
  server_role: ["Chức năng server", "Server dùng để làm gì.", "vd: Web server"],
  location: ["Vị trí", "Phòng máy, văn phòng hoặc khu vực cloud.", "vd: Phòng máy tầng 3"],
  asset_type: ["Loại thiết bị", "Dùng cho PC và thiết bị văn phòng.", "vd: Laptop"],
};

type Tab = "contacts" | CatalogKind;

export function Lists() {
  const [tab, setTab] = useState<Tab>("contacts");
  return (
    <Panel>
      <h1>Danh mục</h1>
      <Tabs<Tab>
        label="Danh mục"
        value={tab}
        onChange={setTab}
        items={[["contacts", "Người phụ trách"], ...Object.entries(CATALOGS).map(([key, [name]]) => [key as Tab, name] as [Tab, string])]}
      />
      <div key={tab} className="swap flex flex-col gap-3.5">
        {tab === "contacts" ? <Contacts /> : <Catalog kind={tab} />}
      </div>
    </Panel>
  );
}

const active = (value: boolean) => <Status tone={value ? "ok" : "off"}>{value ? "Đang dùng" : "Ngừng dùng"}</Status>;

function ActiveField({ value, people }: { value: boolean; people?: boolean }) {
  return (
    <SelectField
      label="Trạng thái"
      name="active"
      defaultValue={String(value)}
      hint={people ? "Người đã nghỉ vẫn hiện ở hồ sơ cũ, và server của họ được nhắc đổi người phụ trách." : "Mục ngừng dùng không hiện khi thêm mới."}
    >
      <option value="true">{people ? "Đang làm việc" : "Đang dùng"}</option>
      <option value="false">{people ? "Đã nghỉ" : "Ngừng dùng"}</option>
    </SelectField>
  );
}

function Contacts() {
  const contacts = useContacts();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Saved<Contact> | "new" | null>(null);
  const record = editing === "new" ? null : editing;
  return (
    <>
      <div className="cluster">
        <input className="input !w-[260px]" type="search" aria-label="Tìm người" placeholder="Tên, email hoặc phòng ban" value={query} onChange={(event) => setQuery(event.target.value)} />
        <p className="flex-1 text-muted">Owner, BO và người giữ thiết bị. Họ không cần có tài khoản đăng nhập.</p>
        <Button variant="primary" onClick={() => setEditing("new")}>
          Thêm người
        </Button>
      </div>
      <Loaded query={contacts}>
        {(data) => {
          const found = data.filter((item) => matches(query, item.name, item.email, item.department));
          if (!found.length) return <Empty title={query ? "Không có ai khớp" : "Chưa có người phụ trách nào"} />;
          return (
            <div className="overflow-x-auto">
              <table className="table min-w-[640px]">
                <thead>
                  <tr>
                    <th className="w-[26%]">Tên</th>
                    <th>Email</th>
                    <th className="w-[14%]">Điện thoại</th>
                    <th className="w-[18%]">Phòng ban</th>
                    <th className="w-[13%]">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {found.map((item, index) => (
                    <tr key={item.id} data-href="" style={order(index)} onClick={() => setEditing(item)}>
                      <th>
                        <button type="button" className="cursor-pointer">
                          {item.name}
                        </button>
                        {item.kind === "team" && <span className="font-normal text-muted"> (nhóm)</span>}
                      </th>
                      <td title={item.email}>{item.email}</td>
                      <td>{item.phone}</td>
                      <td>{item.department}</td>
                      <td>
                        <Status tone={item.active ? "ok" : "off"}>{!item.active ? "Đã nghỉ" : item.kind === "team" ? "Đang dùng" : "Đang làm việc"}</Status>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }}
      </Loaded>
      {editing && (
        <RecordDialog<Contact>
          path="contacts"
          title={record ? `Sửa ${record.name}` : "Thêm người phụ trách"}
          record={record}
          onClose={() => setEditing(null)}
          toInput={({ kind, name = "", email = "", phone = "", department = "", active: on }) => ({
            kind: kind as ContactKind,
            name,
            email,
            phone,
            department,
            active: on !== "false",
          })}
        >
          <SelectField label="Loại" name="kind" defaultValue={record?.kind ?? "person"}>
            <option value="person">Người</option>
            <option value="team">Nhóm</option>
          </SelectField>
          <Field label="Tên" name="name" defaultValue={record?.name} required maxLength={200} autoFocus />
          <Field
            label="Email"
            name="email"
            type="email"
            defaultValue={record?.email}
            hint="Trùng email tài khoản thì người đó tự xem được thiết bị mình giữ."
          />
          <div className="form-grid">
            <Field label="Điện thoại" name="phone" defaultValue={record?.phone} />
            <Field label="Phòng ban" name="department" defaultValue={record?.department} />
          </div>
          {record && <ActiveField value={record.active} people />}
        </RecordDialog>
      )}
    </>
  );
}

function Catalog({ kind }: { kind: CatalogKind }) {
  const items = useCatalog(kind);
  const [editing, setEditing] = useState<Saved<CatalogItem> | "new" | null>(null);
  const record = editing === "new" ? null : editing;
  const [name, note, sample] = CATALOGS[kind];
  return (
    <>
      <div className="cluster">
        <p className="flex-1 text-muted">{note}</p>
        <Button variant="primary" onClick={() => setEditing("new")}>
          Thêm
        </Button>
      </div>
      <Loaded query={items}>
        {(data) =>
          data.length ? (
            <table className="table max-w-[720px]">
              <thead>
                <tr>
                  <th>Tên</th>
                  {kind === "source" && <th className="w-[26%]">VMID</th>}
                  <th className="w-[24%]">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item, index) => (
                  <tr key={item.id} data-href="" style={order(index)} onClick={() => setEditing(item)}>
                    <th>
                      <button type="button" className="cursor-pointer">
                        {item.name}
                      </button>
                    </th>
                    {kind === "source" && <td>{item.cloud ? "Bắt buộc" : "Không bắt buộc"}</td>}
                    <td>{active(item.active)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty title="Chưa có mục nào">
              {kind === "source" && (
                <span>
                  Thêm ít nhất một nguồn trước khi <Link className="link" to="/servers/new">thêm server</Link>.
                </span>
              )}
            </Empty>
          )
        }
      </Loaded>
      {editing && (
        <RecordDialog<CatalogItem>
          path="catalog"
          title={record ? `Sửa ${record.name}` : `Thêm: ${name.toLowerCase()}`}
          record={record}
          onClose={() => setEditing(null)}
          toInput={(values) => ({ kind, name: values.name ?? "", cloud: values.cloud === "true", active: values.active !== "false" })}
        >
          <Field label="Tên" name="name" defaultValue={record?.name} placeholder={sample} required maxLength={100} autoFocus />
          {kind === "source" && (
            <SelectField label="VMID" name="cloud" defaultValue={String(record?.cloud ?? false)} hint="Chọn bắt buộc cho các cloud, vì VMID là cách duy nhất tìm đúng server ở đó.">
              <option value="false">Không bắt buộc</option>
              <option value="true">Bắt buộc</option>
            </SelectField>
          )}
          {record && <ActiveField value={record.active} />}
        </RecordDialog>
      )}
    </>
  );
}

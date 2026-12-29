import { useMe } from "../me";
import { type MutableRefObject, useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { type Saved, useCatalog, useContacts, useRefresh } from "../api/queries";
import type { CatalogItem, CatalogKind, Contact, ContactKind } from "../api/types";
import { AvatarCropDialog } from "../components/AvatarCropDialog";
import { Icon } from "../components/Icon";
import { RecordDialog } from "../components/RecordDialog";
import { toast } from "../components/toast";
import {
  ActionButton,
  Button,
  Dropdown,
  Empty,
  ErrorMessage,
  Field,
  Loaded,
  Pagination,
  Panel,
  QuickPanel,
  Row,
  SelectField,
  SortTh,
  Status,
  Tabs,
  usePagination,
  useSort,
  useUnsavedGuard,
} from "../components/ui";
import { matches } from "../lib/format";
import { useT } from "../lib/i18n";

type Translator = ReturnType<typeof useT>;

function catalogs(t: Translator): Record<CatalogKind, [string, string, string]> {
  return {
    source: [
      t("Nguồn server", "Server sources"),
      t("Nơi tạo ra server và cấp VMID, ví dụ Proxmox, vCenter hoặc một cloud.", "Where servers are provisioned and assigned VMIDs, e.g. Proxmox, vCenter, or a cloud."),
      t("vd: Proxmox", "e.g. Proxmox"),
    ],
    server_role: [t("Chức năng server", "Server roles"), t("Server dùng để làm gì.", "What the server is used for."), t("vd: Web server", "e.g. Web server")],
    location: [t("Vị trí", "Locations"), t("Phòng máy, văn phòng hoặc khu vực cloud.", "Server room, office, or cloud region."), t("vd: Phòng máy tầng 3", "e.g. Server room 3F")],
    asset_type: [t("Loại thiết bị", "Device types"), t("Dùng cho PC và thiết bị văn phòng.", "Used for PCs and office equipment."), t("vd: Laptop", "e.g. Laptop")],
  };
}

type Tab = "contacts" | CatalogKind;

export function Lists() {
  const t = useT();
  const [tab, setTab] = useState<Tab>("contacts");
  const guardRef = useRef<(action: () => void) => void>((fn) => fn());
  const catalogMap = catalogs(t);
  const tabsEl = (
    <Tabs<Tab>
      label={t("Danh mục", "Lists")}
      value={tab}
      onChange={(next) => guardRef.current(() => setTab(next))}
      items={[["contacts", t("Người phụ trách", "Contacts")], ...Object.entries(catalogMap).map(([key, [name]]) => [key as Tab, name] as [Tab, string])]}
    />
  );
  return tab === "contacts" ? <ContactsView tabs={tabsEl} guardRef={guardRef} /> : <CatalogView key={tab} kind={tab} tabs={tabsEl} guardRef={guardRef} />;
}

function ActiveStatus({ value }: { value: boolean }) {
  const t = useT();
  return <Status tone={value ? "ok" : "off"}>{value ? t("Đang dùng", "Active") : t("Ngừng dùng", "Inactive")}</Status>;
}

function contactInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "?";
  const last = parts.at(-1);
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}

function ContactAvatar({ id, name, version, size = 28 }: { id: string; name: string; version?: number; size?: number }) {
  const [failed, setFailed] = useState(false);
  const hasPhoto = (version ?? 0) > 0 && !failed;
  return (
    <span
      className="inline-flex flex-none items-center justify-center overflow-hidden rounded-full border border-border bg-subtle font-semibold text-muted"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) }}
    >
      {hasPhoto ? (
        <img
          src={`/api/v1/contacts/${id}/avatar?v=${version}`}
          alt=""
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        contactInitials(name)
      )}
    </span>
  );
}

function contactAccount(item: Pick<Contact, "kind" | "username" | "email">): string {
  if (item.kind === "team") return "";
  const explicit = item.username?.trim();
  if (explicit) return explicit;
  const email = item.email?.trim() ?? "";
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at).toLowerCase() : "";
}

function ContactsView({ tabs, guardRef }: { tabs: React.ReactNode; guardRef: MutableRefObject<(action: () => void) => void> }) {
  const t = useT();
  const contacts = useContacts();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [adding, setAdding] = useState(false);

  const all = contacts.data ?? [];
  const found = all.filter((item) => matches(query, item.employee_code, contactAccount(item), item.name, item.email, item.department));
  const { sorted, sort, toggle: toggleSort } = useSort(
    found,
    (item, key: "employee_code" | "username" | "name" | "email" | "phone" | "department" | "active") =>
      key === "username" ? contactAccount(item) : item[key],
  );
  const paged = usePagination(sorted, 25);
  const current = all.find((item) => item.id === selectedId);
  if (!current) guardRef.current = (fn) => fn();

  return (
    <>
      <Panel className="panel--fill">
        <h1>{t("Danh mục", "Lists")}</h1>
        {tabs}
        <div className="cluster">
          <input
            className="input !w-[280px]"
            type="search"
            aria-label={t("Tìm người", "Search contacts")}
            placeholder={t("Mã NV, tài khoản, họ tên, email, phòng ban", "Emp. ID, account, name, email, or dept")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              paged.setPage(0);
            }}
          />
          <p className="flex-1 text-muted">{t("Owner, BO và người giữ thiết bị. Họ không cần có tài khoản đăng nhập.", "Owners, BOs, and device holders. They do not need a login account.")}</p>
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("Thêm người", "Add contact")}
          </Button>
        </div>
        <Loaded query={contacts}>
          {() => {
            if (!found.length) return <Empty title={query ? t("Không có ai khớp", "No matching contacts") : t("Chưa có người phụ trách nào", "No contacts yet")} />;
            return (
              <>
                <div className="table-scroll scroll-hover">
                  <table className={`table min-w-[780px] ${current ? "is-compact" : ""}`}>
                    <thead>
                      <tr>
                        <SortTh col="employee_code" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Mã NV", "Emp. ID")}</SortTh>
                        <SortTh col="username" sort={sort} onSort={toggleSort} className="w-[13%]">{t("Tài khoản", "Account")}</SortTh>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className="w-[20%]">{t("Họ và tên", "Full name")}</SortTh>
                        <SortTh col="email" sort={sort} onSort={toggleSort}>Email</SortTh>
                        <SortTh col="phone" sort={sort} onSort={toggleSort} className="w-[12%]">{t("Điện thoại", "Phone")}</SortTh>
                        <SortTh col="department" sort={sort} onSort={toggleSort} className="w-[16%]">{t("Phòng ban", "Department")}</SortTh>
                        <SortTh col="active" sort={sort} onSort={toggleSort} className="w-[11%]">{t("Trạng thái", "Status")}</SortTh>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.items.map((item) => {
                        const account = contactAccount(item);
                        return (
                          <tr
                            key={item.id}
                            data-href=""
                            className={item.id === selectedId ? "is-selected" : ""}
                            onClick={() => guardRef.current(() => setSelectedId(item.id === selectedId ? "" : item.id))}
                          >
                            <td className="mono text-muted">{item.employee_code || "—"}</td>
                            <td className="mono text-muted" title={account || undefined}>{account || "—"}</td>
                            <th>
                              <button type="button" className="inline-flex max-w-full cursor-pointer items-center gap-2">
                                <ContactAvatar key={`${item.id}-${item.avatar_version ?? 0}`} id={item.id} name={item.name} version={item.avatar_version} size={26} />
                                <span className="truncate">{item.name}</span>
                              </button>
                              {item.kind === "team" && <span className="font-normal text-muted"> {t("(nhóm)", "(team)")}</span>}
                            </th>
                            <td title={item.email}>{item.email}</td>
                            <td>{item.phone}</td>
                            <td>{item.department}</td>
                            <td>
                              <Status tone={item.active ? "ok" : "off"}>
                                {!item.active ? t("Đã nghỉ", "Inactive") : item.kind === "team" ? t("Đang dùng", "Active") : t("Đang làm việc", "Active")}
                              </Status>
                            </td>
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
                  unit={t("người", "contacts")}
                />
              </>
            );
          }}
        </Loaded>
      </Panel>

      {current && (
        <ContactPanel
          key={`${current.id}-${current.version}`}
          contact={current}
          guardRef={guardRef}
          onClose={() => setSelectedId("")}
        />
      )}

      {adding && (
        <RecordDialog<Contact>
          path="contacts"
          title={t("Thêm người phụ trách", "Add contact")}
          record={null}
          onClose={() => setAdding(false)}
          toInput={({ kind, employee_code = "", username = "", name = "", email = "", phone = "", department = "" }) => ({
            kind: kind as ContactKind,
            employee_code,
            username,
            name,
            email,
            phone,
            department,
            active: true,
          })}
        >
          <SelectField label={t("Loại", "Type")} name="kind" defaultValue="person">
            <option value="person">{t("Người", "Person")}</option>
            <option value="team">{t("Nhóm", "Team")}</option>
          </SelectField>
          <div className="form-grid">
            <Field label={t("Mã nhân viên", "Employee ID")} name="employee_code" className="mono" placeholder={t("vd: NV-001", "e.g. EMP-001")} maxLength={40} />
            <Field label={t("Tài khoản (ID)", "Account")} name="username" className="mono" placeholder={t("vd: oanhbt, hieubt20", "e.g. oanhbt, hieubt20")} maxLength={60} />
          </div>
          <Field label={t("Họ và tên", "Full name")} name="name" required maxLength={200} autoFocus />
          <Field
            label="Email"
            name="email"
            type="email"
            hint={t("Trùng email tài khoản thì người đó tự xem được thiết bị mình giữ.", "If this matches a user account email, that user can view devices assigned to them.")}
          />
          <div className="form-grid">
            <Field label={t("Điện thoại", "Phone")} name="phone" />
            <Field label={t("Phòng ban", "Department")} name="department" />
          </div>
        </RecordDialog>
      )}
    </>
  );
}

function ContactPanel({
  contact,
  guardRef,
  onClose,
}: {
  contact: Saved<Contact>;
  guardRef: MutableRefObject<(action: () => void) => void>;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const [editing, setEditing] = useState(false);
  const [editingAvatar, setEditingAvatar] = useState(false);
  const [kind, setKind] = useState<ContactKind>(contact.kind);
  const [employeeCode, setEmployeeCode] = useState(contact.employee_code ?? "");
  const [username, setUsername] = useState(contact.username ?? "");
  const [name, setName] = useState(contact.name);
  const [email, setEmail] = useState(contact.email);
  const [phone, setPhone] = useState(contact.phone);
  const [department, setDepartment] = useState(contact.department);
  const [active, setActive] = useState(contact.active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const dirty =
    editing &&
    (kind !== contact.kind ||
      employeeCode !== (contact.employee_code ?? "") ||
      username !== (contact.username ?? "") ||
      name !== contact.name ||
      email !== contact.email ||
      phone !== contact.phone ||
      department !== contact.department ||
      active !== contact.active);

  const resetDraft = () => {
    setKind(contact.kind);
    setEmployeeCode(contact.employee_code ?? "");
    setUsername(contact.username ?? "");
    setName(contact.name);
    setEmail(contact.email);
    setPhone(contact.phone);
    setDepartment(contact.department);
    setActive(contact.active);
    setError(null);
    setEditing(false);
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    if (!name.trim()) {
      setError(new Error(t("Tên không được để trống.", "Name is required.")));
      return false;
    }
    setSaving(true);
    try {
      await api("PATCH", `/contacts/${contact.id}`, {
        kind,
        employee_code: employeeCode.trim(),
        username: username.trim(),
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        department: department.trim(),
        active,
        version: contact.version,
      });
      await refresh();
      toast(t("Đã lưu", "Saved"));
      setEditing(false);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const { guard, modal } = useUnsavedGuard({ dirty, onSave: save, onDiscard: resetDraft });
  guardRef.current = guard;

  return (
    <>
      <QuickPanel
        label={contact.name}
        title={contact.name}
        status={
          <Status tone={contact.active ? "ok" : "off"}>
            {!contact.active ? t("Đã nghỉ", "Inactive") : contact.kind === "team" ? t("Nhóm đang dùng", "Active team") : t("Đang làm việc", "Active")}
          </Status>
        }
        onClose={() => guard(onClose)}
        width={344}
      >
        {editing ? (
          <form
            className="flex flex-col gap-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <ErrorMessage error={error} />
            <div className="form-field">
              <label>{t("Loại", "Type")}</label>
              <Dropdown
                value={kind}
                options={[
                  { value: "person", label: t("Người", "Person") },
                  { value: "team", label: t("Nhóm", "Team") },
                ]}
                onChange={(next) => setKind(next as ContactKind)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="ct-code">{t("Mã nhân viên", "Employee ID")}</label>
              <input id="ct-code" className="input mono" value={employeeCode} placeholder={t("vd: NV-001", "e.g. EMP-001")} onChange={(e) => setEmployeeCode(e.target.value)} maxLength={40} />
            </div>
            {kind === "person" && (
              <div className="form-field">
                <label htmlFor="ct-username">{t("Tài khoản (ID)", "Account")}</label>
                <input id="ct-username" className="input mono" value={username} placeholder={contactAccount(contact) || t("vd: oanhbt, hieubt20", "e.g. oanhbt, hieubt20")} onChange={(e) => setUsername(e.target.value)} maxLength={60} />
              </div>
            )}
            <div className="form-field">
              <label htmlFor="ct-name">
                {t("Họ và tên", "Full name")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input id="ct-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoFocus />
            </div>
            <div className="form-field">
              <label htmlFor="ct-email">Email</label>
              <input id="ct-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="ct-phone">{t("Điện thoại", "Phone")}</label>
              <input id="ct-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="ct-dept">{t("Phòng ban", "Department")}</label>
              <input id="ct-dept" className="input" value={department} onChange={(e) => setDepartment(e.target.value)} />
            </div>
            <div className="form-field">
              <label>{t("Trạng thái", "Status")}</label>
              <Dropdown
                value={String(active)}
                options={[
                  { value: "true", label: t("Đang làm việc", "Active") },
                  { value: "false", label: t("Đã nghỉ", "Inactive") },
                ]}
                onChange={(next) => setActive(next !== "false")}
              />
            </div>
            <div className="cluster pt-1">
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t("Đang lưu…", "Saving…") : t("Lưu", "Save")}
              </Button>
              <Button disabled={saving} onClick={() => guard(resetDraft)}>
                {t("Hủy", "Cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-lg border border-border bg-subtle/50 p-3">
              <ContactAvatar
                key={`${contact.id}-${contact.avatar_version ?? 0}`}
                id={contact.id}
                name={contact.name}
                version={contact.avatar_version}
                size={48}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-text">{contact.name}</div>
                <div className="truncate text-[12px] text-muted">
                  {(contact.avatar_version ?? 0) > 0
                    ? t("Tự động đồng bộ khi cấp tài khoản mới", "Auto-copied when creating a user account")
                    : t("Chưa có ảnh đại diện", "No avatar uploaded")}
                </div>
              </div>
              <Button small onClick={() => setEditingAvatar(true)}>
                <Icon name="camera" size={13} />
                {(contact.avatar_version ?? 0) > 0 ? t("Đổi ảnh", "Edit") : t("Ảnh", "Photo")}
              </Button>
            </div>
            <div className="cluster">
              <Button onClick={() => setEditing(true)}>
                <Icon name="edit" size={14} />
                {t("Chỉnh sửa", "Edit")}
              </Button>
              <ActionButton
                variant="danger"
                ask={t(`Xóa ${contact.name}?`, `Delete ${contact.name}?`)}
                action={async () => {
                  await api("DELETE", `/contacts/${contact.id}?version=${contact.version}`);
                  await refresh();
                  toast(t("Đã xóa", "Deleted"));
                  onClose();
                }}
              >
                {t("Xóa", "Delete")}
              </ActionButton>
            </div>
            <div>
              <Row label={t("Loại", "Type")}>{contact.kind === "team" ? t("Nhóm", "Team") : t("Người", "Person")}</Row>
              <Row label={t("Mã nhân viên", "Employee ID")}>
                <span className="mono">{contact.employee_code || "—"}</span>
              </Row>
              {contact.kind === "person" && (
                <Row label={t("Tài khoản (ID)", "Account")}>
                  <span className="mono">{contactAccount(contact) || "—"}</span>
                </Row>
              )}
              <Row label={t("Họ và tên", "Full name")}>{contact.name}</Row>
              <Row label="Email">{contact.email || "—"}</Row>
              <Row label={t("Điện thoại", "Phone")}>{contact.phone || "—"}</Row>
              <Row label={t("Phòng ban", "Department")}>{contact.department || "—"}</Row>
            </div>
          </>
        )}
      </QuickPanel>
      {editingAvatar && (
        <AvatarCropDialog
          basePath={`/contacts/${contact.id}/avatar`}
          onClose={() => setEditingAvatar(false)}
          onSaved={refresh}
        />
      )}
      {modal}
    </>
  );
}

function CatalogView({
  kind,
  tabs,
  guardRef,
}: {
  kind: CatalogKind;
  tabs: React.ReactNode;
  guardRef: MutableRefObject<(action: () => void) => void>;
}) {
  const t = useT();
  const items = useCatalog(kind);
  const editable = useMe().canEditCatalogKind(kind);
  const [selectedId, setSelectedId] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, note, sample] = catalogs(t)[kind];

  const all = items.data ?? [];
  const { sorted, sort, toggle: toggleSort } = useSort(
    all,
    (item, key: "name" | "cloud" | "active") => item[key],
  );
  const paged = usePagination(sorted, 25);
  const current = all.find((item) => item.id === selectedId);
  if (!current) guardRef.current = (fn) => fn();

  return (
    <>
      <Panel className="panel--fill">
        <h1>{t("Danh mục", "Lists")}</h1>
        {tabs}
        <div className="cluster">
          <p className="flex-1 text-muted">{note}</p>
          {editable && <Button variant="primary" onClick={() => setAdding(true)}>
            {t("Thêm", "Add")}
          </Button>}
        </div>
        <Loaded query={items}>
          {() =>
            all.length ? (
              <>
                <div className="table-scroll scroll-hover">
                  <table className="table">
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort}>{t("Tên", "Name")}</SortTh>
                        {kind === "source" && <SortTh col="cloud" sort={sort} onSort={toggleSort} className="w-[26%]">VMID</SortTh>}
                        <SortTh col="active" sort={sort} onSort={toggleSort} className="w-[24%]">{t("Trạng thái", "Status")}</SortTh>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.items.map((item) => (
                        <tr
                          key={item.id}
                          data-href=""
                          className={item.id === selectedId ? "is-selected" : ""}
                          onClick={() => guardRef.current(() => setSelectedId(item.id === selectedId ? "" : item.id))}
                        >
                          <th>
                            <button type="button" className="cursor-pointer">
                              {item.name}
                            </button>
                          </th>
                          {kind === "source" && <td>{item.cloud ? t("Bắt buộc", "Required") : t("Không bắt buộc", "Optional")}</td>}
                          <td>
                            <ActiveStatus value={item.active} />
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
                  unit={t("mục", "items")}
                />
              </>
            ) : (
              <Empty title={t("Chưa có mục nào", "No items yet")}>
                {editable && kind === "source" && (
                  <span>
                    {t(
                      <>
                        Thêm ít nhất một nguồn trước khi <Link className="link" to="/servers/new">thêm server</Link>.
                      </>,
                      <>
                        Add at least one source before <Link className="link" to="/servers/new">adding a server</Link>.
                      </>,
                    )}
                  </span>
                )}
              </Empty>
            )
          }
        </Loaded>
      </Panel>

      {current && (
        <CatalogPanel
          key={`${current.id}-${current.version}`}
          item={current}
          kind={kind}
          sample={sample}
          guardRef={guardRef}
          onClose={() => setSelectedId("")}
        />
      )}

      {editable && adding && (
        <RecordDialog<CatalogItem>
          path="catalog"
          title={t(`Thêm: ${name.toLowerCase()}`, `Add: ${name.toLowerCase()}`)}
          record={null}
          onClose={() => setAdding(false)}
          toInput={(values) => ({ kind, name: values.name ?? "", cloud: values.cloud === "true", active: true })}
        >
          <Field label={t("Tên", "Name")} name="name" placeholder={sample} required maxLength={100} autoFocus />
          {kind === "source" && (
            <SelectField
              label="VMID"
              name="cloud"
              defaultValue="false"
              hint={t("Chọn bắt buộc cho các cloud, vì VMID là cách duy nhất tìm đúng server ở đó.", "Set to required for cloud providers where VMID is the only way to uniquely identify a server.")}
            >
              <option value="false">{t("Không bắt buộc", "Optional")}</option>
              <option value="true">{t("Bắt buộc", "Required")}</option>
            </SelectField>
          )}
        </RecordDialog>
      )}
    </>
  );
}

function CatalogPanel({
  item,
  kind,
  sample,
  guardRef,
  onClose,
}: {
  item: Saved<CatalogItem>;
  kind: CatalogKind;
  sample: string;
  guardRef: MutableRefObject<(action: () => void) => void>;
  onClose: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const editable = useMe().canEditCatalogKind(kind);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);
  const [cloud, setCloud] = useState(item.cloud);
  const [active, setActive] = useState(item.active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const dirty = editing && (name !== item.name || cloud !== item.cloud || active !== item.active);

  const resetDraft = () => {
    setName(item.name);
    setCloud(item.cloud);
    setActive(item.active);
    setError(null);
    setEditing(false);
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    if (!name.trim()) {
      setError(new Error(t("Tên không được để trống.", "Name is required.")));
      return false;
    }
    setSaving(true);
    try {
      await api("PATCH", `/catalog/${item.id}`, {
        kind,
        name: name.trim(),
        cloud,
        active,
        version: item.version,
      });
      await refresh();
      toast(t("Đã lưu", "Saved"));
      setEditing(false);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const { guard, modal } = useUnsavedGuard({ dirty, onSave: save, onDiscard: resetDraft });
  guardRef.current = guard;

  return (
    <>
      <QuickPanel label={item.name} title={item.name} status={<ActiveStatus value={item.active} />} onClose={() => guard(onClose)} width={344}>
        {editable && editing ? (
          <form
            className="flex flex-col gap-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <ErrorMessage error={error} />
            <div className="form-field">
              <label htmlFor="cat-name">
                {t("Tên", "Name")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input id="cat-name" className="input" value={name} placeholder={sample} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus />
            </div>
            {kind === "source" && (
              <div className="form-field">
                <label>VMID</label>
                <Dropdown
                  value={String(cloud)}
                  options={[
                    { value: "false", label: t("Không bắt buộc", "Optional") },
                    { value: "true", label: t("Bắt buộc", "Required") },
                  ]}
                  onChange={(next) => setCloud(next === "true")}
                />
              </div>
            )}
            <div className="form-field">
              <label>{t("Trạng thái", "Status")}</label>
              <Dropdown
                value={String(active)}
                options={[
                  { value: "true", label: t("Đang dùng", "Active") },
                  { value: "false", label: t("Ngừng dùng", "Inactive") },
                ]}
                onChange={(next) => setActive(next !== "false")}
              />
            </div>
            <div className="cluster pt-1">
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t("Đang lưu…", "Saving…") : t("Lưu", "Save")}
              </Button>
              <Button disabled={saving} onClick={() => guard(resetDraft)}>
                {t("Hủy", "Cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {editable && <div className="cluster">
              <Button onClick={() => setEditing(true)}>
                <Icon name="edit" size={14} />
                {t("Chỉnh sửa", "Edit")}
              </Button>
              <ActionButton
                variant="danger"
                ask={t(`Xóa ${item.name}?`, `Delete ${item.name}?`)}
                action={async () => {
                  await api("DELETE", `/catalog/${item.id}?version=${item.version}`);
                  await refresh();
                  toast(t("Đã xóa", "Deleted"));
                  onClose();
                }}
              >
                {t("Xóa", "Delete")}
              </ActionButton>
            </div>}
            <div>
              <Row label={t("Tên", "Name")}>{item.name}</Row>
              {kind === "source" && <Row label="VMID">{item.cloud ? t("Bắt buộc", "Required") : t("Không bắt buộc", "Optional")}</Row>}
              <Row label={t("Trạng thái", "Status")}>
                <ActiveStatus value={item.active} />
              </Row>
            </div>
          </>
        )}
      </QuickPanel>
      {modal}
    </>
  );
}

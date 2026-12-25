import { useState } from "react";
import { api } from "../api/client";
import { type Saved, useAccounts, useGroups, useProjects, useRefresh } from "../api/queries";
import type { AccountRow, AccountWithPassword, Group, Permission, Role } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Button, Dialog, Empty, Field, Form, Loaded, Panel, QuickPanel, Row, Secret, SelectField, Status, Tabs, order } from "../components/ui";
import { ago, date, dateTime, matches } from "../lib/format";
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from "../lib/labels";
import { useMe } from "../me";
import { Select } from "./Servers";

type GroupRow = Saved<Group> & { user_ids: string[] };
const roles = Object.keys(ROLES) as Role[];
const seesAll = (role: Role) => ROLE_PERMISSIONS[role]("projects.view");

export function Users() {
  const [tab, setTab] = useState<"users" | "groups">("users");
  return (
    <>
      {tab === "users" ? <Accounts tabs={<Views value={tab} onChange={setTab} />} /> : <Groups tabs={<Views value={tab} onChange={setTab} />} />}
    </>
  );
}

function Views({ value, onChange }: { value: "users" | "groups"; onChange: (value: "users" | "groups") => void }) {
  return <Tabs label="Người dùng và quyền" value={value} onChange={onChange} items={[["users", "Người dùng"], ["groups", "Phân quyền"]]} />;
}

function AccountState({ account }: { account: AccountRow }) {
  if (!account.active) return <Status tone="off">Đã khóa</Status>;
  return account.last_login_at ? <Status tone="ok">Hoạt động</Status> : <Status tone="warn">Chưa đăng nhập</Status>;
}

function Accounts({ tabs }: { tabs: React.ReactNode }) {
  const accounts = useAccounts();
  const projects = useProjects();
  const refresh = useRefresh();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("");
  const [noTwoFactor, setNoTwoFactor] = useState(false);
  const [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState<AccountWithPassword | null>(null);
  const all = accounts.data ?? [];
  const found = all.filter((account) => (!role || account.role === role) && (!noTwoFactor || !account.two_factor) && matches(query, account.name, account.email));
  const current = all.find((account) => account.id === selected);
  const scope = (account: AccountRow) => {
    if (seesAll(account.role)) return "Mọi dự án";
    const names = account.project_ids.map((id) => projects.data?.find((project) => project.id === id)?.name).filter(Boolean);
    return names.length ? names.join(", ") : "";
  };
  const without = all.filter((account) => account.active && !account.two_factor).length;
  return (
    <>
      <Panel>
        <div className="cluster">
          <div className="flex-1">
            <h1>Người dùng</h1>
            {accounts.data && (
              <p className="text-muted">
                {all.length} người, {without} chưa bật xác thực hai lớp
              </p>
            )}
          </div>
          <Button variant="primary" onClick={() => setAdding(true)}>
            Thêm người dùng
          </Button>
        </div>
        {tabs}
        <div className="cluster">
          <input className="input !w-[240px]" type="search" aria-label="Tìm người dùng" placeholder="Tên hoặc email" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Select label="Mọi vai trò" value={role} onChange={setRole} options={roles.map((key) => [key, ROLES[key][0]] as const)} />
          <Button active={noTwoFactor} onClick={() => setNoTwoFactor(!noTwoFactor)}>
            Chưa bật hai lớp
          </Button>
        </div>
        <Loaded query={accounts}>
          {() =>
            found.length ? (
              <div className="overflow-x-auto">
                <table className={`table user-table min-w-[760px] ${current ? "is-compact" : ""}`}>
                  <thead>
                    <tr>
                      <th className="w-[18%]">Họ tên</th>
                      <th className="w-[22%]">Email</th>
                      <th className="w-[14%]">Vai trò</th>
                      <th>Dự án</th>
                      <th className="w-[10%]">Hai lớp</th>
                      <th className="w-[13%]">Trạng thái</th>
                      <th className="w-[12%]">Đăng nhập cuối</th>
                    </tr>
                  </thead>
                  <tbody>
                    {found.map((account, index) => (
                      <tr
                        key={account.id}
                        data-href=""
                        style={order(index)}
                        className={account.id === selected ? "is-selected" : ""}
                        onClick={() => setSelected(account.id === selected ? "" : account.id)}
                      >
                        <th>
                          <button type="button" className="cursor-pointer">
                            {account.name}
                          </button>
                        </th>
                        <td title={account.email}>{account.email}</td>
                        <td>{ROLES[account.role][0]}</td>
                        <td title={scope(account)}>{scope(account) || <span className="text-muted">Chưa gán</span>}</td>
                        <td>{account.two_factor ? <Status tone="ok">Đã bật</Status> : <span className="missing">Chưa bật</span>}</td>
                        <td>
                          <AccountState account={account} />
                        </td>
                        <td title={dateTime(account.last_login_at)}>{ago(account.last_login_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="Không có ai khớp" />
            )
          }
        </Loaded>
      </Panel>
      {current && <AccountPanel key={`${current.id}${current.version}`} account={current} onClose={() => setSelected("")} onPassword={setPassword} />}
      {adding && (
        <Dialog title="Thêm người dùng" onClose={() => setAdding(false)}>
          <Form
            submit="Tạo tài khoản"
            actions={<Button onClick={() => setAdding(false)}>Hủy</Button>}
            onSubmit={async (values) => {
              const created = await api<AccountWithPassword>("POST", "/users", values);
              await refresh();
              setAdding(false);
              setSelected(created.account.id);
              setPassword(created);
            }}
          >
            <Field label="Họ tên" name="name" required autoFocus maxLength={200} />
            <Field label="Email" name="email" type="email" required />
            <RoleField value="project" />
          </Form>
        </Dialog>
      )}
      {password && (
        <Dialog title={`Mật khẩu cho ${password.account.name}`} onClose={() => setPassword(null)}>
          <p>
            Gửi mật khẩu này cho {password.account.name} qua kênh riêng. Mật khẩu <b>chỉ hiện một lần</b> và phải đổi ngay khi đăng nhập.
          </p>
          <Secret value={password.one_time_password} />
          <Button variant="primary" className="self-start" onClick={() => setPassword(null)}>
            Đã gửi
          </Button>
        </Dialog>
      )}
    </>
  );
}

function RoleField({ value, disabled, onChange }: { value: Role; disabled?: boolean; onChange?: (role: Role) => void }) {
  const [role, setRole] = useState(value);
  return (
    <SelectField
      label="Vai trò"
      name="role"
      value={role}
      disabled={disabled}
      onChange={(event) => {
        setRole(event.target.value as Role);
        onChange?.(event.target.value as Role);
      }}
      hint={disabled ? "Bạn không thể tự đổi vai trò của mình." : ROLES[role][1]}
    >
      {roles.map((key) => (
        <option key={key} value={key}>
          {ROLES[key][0]}
        </option>
      ))}
    </SelectField>
  );
}

function AccountPanel({ account, onClose, onPassword }: { account: AccountRow; onClose: () => void; onPassword: (value: AccountWithPassword) => void }) {
  const { user } = useMe();
  const refresh = useRefresh();
  const projects = useProjects();
  const groups = useGroups();
  const [role, setRole] = useState(account.role);
  const [chosen, setChosen] = useState(account.project_ids);
  const me = account.id === user.id;
  const own = groups.data?.filter((group) => group.user_ids.includes(account.id)) ?? [];
  const update = (change: Partial<Pick<AccountRow, "name" | "role" | "active">>) =>
    api("PATCH", `/users/${account.id}`, { name: account.name, role: account.role, active: account.active, version: account.version, ...change });
  return (
    <QuickPanel label={`Tài khoản ${account.name}`} title={account.name} status={<AccountState account={account} />} onClose={onClose} width={336}>
      <Form
        submit="Lưu"
        onSubmit={async ({ name = "" }) => {
          await update({ name, role });
          if (!seesAll(role) && [...chosen].sort().join() !== [...account.project_ids].sort().join()) {
            await api("PUT", `/users/${account.id}/projects`, { project_ids: chosen });
          }
          await refresh();
          toast(`Đã lưu ${name}`);
        }}
      >
        <Field label="Họ tên" name="name" defaultValue={account.name} required maxLength={200} />
        <RoleField value={account.role} disabled={me} onChange={setRole} />
        {seesAll(role) ? (
          <p className="text-muted">Vai trò này xem được mọi dự án.</p>
        ) : (
          <fieldset>
            <legend className="pb-1 font-semibold">Dự án được xem</legend>
            <div className="max-h-52 overflow-auto rounded-[3px] border border-border px-2.5 py-1">
              {projects.data?.map((project) => (
                <label key={project.id} className="flex cursor-pointer items-center gap-2 py-1">
                  <input
                    type="checkbox"
                    checked={chosen.includes(project.id)}
                    onChange={() => setChosen(chosen.includes(project.id) ? chosen.filter((id) => id !== project.id) : [...chosen, project.id])}
                  />
                  <span className="truncate">{project.name}</span>
                </label>
              ))}
              {!projects.data?.length && <p className="text-muted">Chưa có dự án nào.</p>}
            </div>
          </fieldset>
        )}
      </Form>
      <div>
        <Row label="Email">{account.email}</Row>
        <Row label="Nhóm quyền">{own.map((group) => group.name).join(", ")}</Row>
        <Row label="Hai lớp">{account.two_factor ? "Đã bật" : "Chưa bật"}</Row>
        <Row label="Tạo ngày">{date(account.created_at)}</Row>
      </div>
      {!me && (
        <div className="flex flex-col items-start gap-2 border-t border-border pt-3.5">
          <ActionButton
            ask="Cấp mật khẩu mới dùng một lần? Người này bị đăng xuất khỏi mọi thiết bị."
            action={async () => {
              const result = await api<AccountWithPassword>("POST", `/users/${account.id}/reset-password`);
              await refresh();
              onPassword(result);
            }}
          >
            Cấp lại mật khẩu
          </ActionButton>
          {account.two_factor && (
            <ActionButton
              ask="Đặt lại xác thực hai lớp? Lần đăng nhập tới, người này phải quét mã QR mới."
              action={async () => {
                await api("POST", `/users/${account.id}/reset-2fa`);
                await refresh();
                toast("Đã đặt lại xác thực hai lớp");
              }}
            >
              Đặt lại hai lớp
            </ActionButton>
          )}
          <ActionButton
            variant={account.active ? "danger" : "secondary"}
            ask={account.active ? "Khóa tài khoản này? Người dùng bị đăng xuất ngay và không vào lại được." : undefined}
            action={async () => {
              await update({ active: !account.active });
              await refresh();
              toast(account.active ? `Đã khóa ${account.name}` : `Đã mở khóa ${account.name}`);
            }}
          >
            {account.active ? "Khóa tài khoản" : "Mở khóa tài khoản"}
          </ActionButton>
        </div>
      )}
    </QuickPanel>
  );
}

/** Roles are fixed; groups add permissions on top. */
function Groups({ tabs }: { tabs: React.ReactNode }) {
  const groups = useGroups();
  const [editing, setEditing] = useState<GroupRow | "new" | null>(null);
  const list = groups.data ?? [];
  return (
    <Panel>
      <div className="cluster">
        <div className="flex-1">
          <h1>Phân quyền</h1>
          <p className="text-muted">Mỗi người có một vai trò. Cần thêm quyền thì cho người đó vào một nhóm, không cần đổi vai trò.</p>
        </div>
        <Button variant="primary" onClick={() => setEditing("new")}>
          Thêm nhóm quyền
        </Button>
      </div>
      {tabs}
      <Loaded query={groups}>
        {() => (
          <div className="overflow-x-auto">
            <table className="table role-matrix">
              <thead>
                <tr>
                  <th className="w-[230px]">Quyền</th>
                  {roles.map((role) => (
                    <th key={role} title={ROLES[role][1]}>
                      {ROLES[role][0]}
                    </th>
                  ))}
                  {list.map((group) => (
                    <th key={group.id}>
                      <button type="button" className="link text-left" onClick={() => setEditing(group)}>
                        {group.name}
                      </button>
                      <span className="block font-normal text-muted">nhóm, {group.user_ids.length} người</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSIONS.map(([title, permissions]) => [
                  <tr key={title} className="role-matrix__group">
                    <th colSpan={1 + roles.length + list.length}>{title}</th>
                  </tr>,
                  ...permissions.map(([key, name]) => (
                    <tr key={key}>
                      <th className="!font-normal">{name}</th>
                      {roles.map((role) => (
                        <td key={role}>
                          <Allowed yes={ROLE_PERMISSIONS[role](key)} own={role === "project" && key === "projects.view"} />
                        </td>
                      ))}
                      {list.map((group) => (
                        <td key={group.id}>
                          <Allowed yes={group.permissions.includes(key)} />
                        </td>
                      ))}
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
      <p className="max-w-[720px] text-muted">
        Người chỉ xem được một số dự án thì các quyền trong nhóm cũng chỉ áp dụng cho những dự án đó. Mật khẩu server không nằm trong vai trò nào ngoài Quản trị, nên phải cấp riêng và mỗi lần xem đều được ghi lại.
      </p>
      {editing && <GroupDialog key={editing === "new" ? "new" : editing.id} group={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function Allowed({ yes, own }: { yes: boolean; own?: boolean }) {
  if (own) return <Status tone="off">Dự án được chọn</Status>;
  return yes ? <Status tone="ok">Có</Status> : <span className="text-muted">Không</span>;
}

function GroupDialog({ group, onClose }: { group: GroupRow | null; onClose: () => void }) {
  const refresh = useRefresh();
  const accounts = useAccounts();
  const [permissions, setPermissions] = useState<Permission[]>(group?.permissions ?? []);
  const [members, setMembers] = useState(group?.user_ids ?? []);
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);
  const done = async (text: string) => {
    await refresh();
    toast(text);
    onClose();
  };
  return (
    <Dialog title={group ? `Nhóm ${group.name}` : "Thêm nhóm quyền"} wide onClose={onClose}>
      <Form
        submit="Lưu"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async ({ name = "" }) => {
          let id = group?.id;
          if (group) await api("PATCH", `/groups/${group.id}`, { name, permissions, version: group.version });
          else id = (await api<{ id: string }>("POST", "/groups", { name, permissions })).id;
          await api("PUT", `/groups/${id}/members`, { user_ids: members });
          await done(`Đã lưu nhóm ${name}, có hiệu lực ngay`);
        }}
      >
        <Field label="Tên nhóm" name="name" defaultValue={group?.name} placeholder="vd: Trưởng dự án" required maxLength={100} autoFocus={!group} />
        <div className="form-grid">
          {PERMISSIONS.map(([title, items]) => (
            <fieldset key={title}>
              <legend className="font-semibold">{title}</legend>
              {items.map(([key, name]) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 py-[3px]">
                  <input type="checkbox" checked={permissions.includes(key)} onChange={() => setPermissions(toggle(permissions, key))} />
                  {name}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <fieldset>
          <legend className="pb-1 font-semibold">Người trong nhóm</legend>
          <div className="grid max-h-44 grid-cols-[repeat(auto-fill,minmax(220px,1fr))] overflow-auto rounded-[3px] border border-border px-2.5 py-1">
            {accounts.data
              ?.filter((account) => account.role !== "admin" && (account.active || members.includes(account.id)))
              .map((account) => (
                <label key={account.id} className="flex min-w-0 cursor-pointer items-center gap-2 py-1" title={account.email}>
                  <input type="checkbox" checked={members.includes(account.id)} onChange={() => setMembers(toggle(members, account.id))} />
                  <span className="truncate">{account.name}</span>
                </label>
              ))}
          </div>
        </fieldset>
      </Form>
      {group && (
        <div className="border-t border-border pt-3.5">
          <ActionButton
            variant="danger"
            ask="Xóa nhóm này? Người trong nhóm mất các quyền trên ngay."
            action={async () => {
              await api("DELETE", `/groups/${group.id}?version=${group.version}`);
              await done("Đã xóa nhóm");
            }}
          >
            Xóa nhóm
          </ActionButton>
        </div>
      )}
    </Dialog>
  );
}

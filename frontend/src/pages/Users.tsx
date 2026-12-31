import { contactAccount, personDetail } from "../lib/people";
import { useTableOptions } from "../components/TableOptions";
import { useTableQuery, useTableTab } from "../lib/tableQuery";
import { AccountDelivery, RequestInbox, useInbox } from "../components/AccountMail";
import { SentMailPanel, useMailLogs } from "../components/MailLogs";
import { ProfileHover } from "../components/ProfileCard";
import { KeyRound, Lock, ShieldOff, Trash2, Unlock } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../api/client";
import { type Saved, useAccounts, useContacts, useGroups, useProfileDetail, useProjects, useRefresh } from "../api/queries";
import type { AccountRow, AccountWithPassword, Contact, Group, Permission, Role } from "../api/types";
import { Icon } from "../components/Icon";
import { Picker } from "../components/Picker";
import { SearchInput } from "../components/SearchInput";
import { toast } from "../components/toast";
import { startViewAs } from "../components/ViewAs";
import { ActionButton, Button, Dialog, Empty, ErrorMessage, Field, Form, Loaded, Pagination, Panel, PreserveEditor, QuickPanel, Row, SelectField, SortTh, Status, Tabs, usePagination, useSort, useUnsavedGuard } from "../components/ui";
import { ago, date, dateTime, matches } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { ROLE_PERMISSIONS, permissionGroups, roleLabels } from "../lib/labels";
import { useMe } from "../me";
import { Select } from "./Servers";

type GroupRow = Saved<Group> & { user_ids: string[] };
const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
const seesAll = (role: Role) => ROLE_PERMISSIONS[role]("projects.view");
const canGrantThroughGroup = (permission: Permission) => permission !== "secrets.view" && permission !== "secrets.edit";

type UsersTab = "users" | "groups" | "inbox" | "sent";

export function Users() {
  const { isSuperAdmin } = useMe();
  const [tab, setTab] = useTableTab<UsersTab>("users.tab", isSuperAdmin ? ["users", "groups", "inbox", "sent"] : ["users", "groups", "inbox"]);
  const guardRef = useRef<(action: () => void) => void>((fn) => fn());
  const switchTab = (next: UsersTab) => guardRef.current(() => setTab(next));
  if (tab === "inbox") return <RequestInbox tabs={<Views value={tab} onChange={switchTab} />} />;
  if (tab === "sent") return <SentMailPanel tabs={<Views value={tab} onChange={switchTab} />} />;
  return (
    <>
      {tab === "users" ? (
        <Accounts tabs={<Views value={tab} onChange={switchTab} />} guardRef={guardRef} />
      ) : (
        <Groups tabs={<Views value={tab} onChange={switchTab} />} />
      )}
    </>
  );
}

function Views({ value, onChange }: { value: UsersTab; onChange: (value: UsersTab) => void }) {
  const t = useT();
  const { isSuperAdmin } = useMe();
  const pending = useInbox().data?.filter((r) => r.status === "pending").length;
  const failedLogs = useMailLogs(isSuperAdmin).data?.filter((r) => r.error).length;
  const items: [UsersTab, string, number | undefined][] = [
    ["users", t("Người dùng", "Users"), undefined],
    ["groups", t("Phân quyền", "Permissions"), undefined],
    ["inbox", t("Hộp thư", "Inbox"), pending || undefined],
  ];
  if (isSuperAdmin) {
    items.push(["sent", t("Email đã gửi", "Sent emails"), failedLogs || undefined]);
  }
  return (
    <Tabs
      label={t("Người dùng và quyền", "Users and permissions")}
      value={value}
      onChange={onChange}
      items={items}
    />
  );
}

function AccountState({ account }: { account: AccountRow }) {
  const t = useT();
  if (!account.active) return <Status tone="off">{t("Đã khóa", "Locked")}</Status>;
  return account.last_login_at ? <Status tone="ok">{t("Hoạt động", "Active")}</Status> : <Status tone="warn">{t("Chưa đăng nhập", "Never signed in")}</Status>;
}

function EmailState({ account }: { account: AccountRow }) {
  const t = useT();
  return account.receive_emails
    ? <Status tone="ok">{t("Đang nhận", "Receiving")}</Status>
    : <Status tone="off">{t("Đã tắt", "Muted")}</Status>;
}

/** Turns the emails of one account on or off from its row. People who may not edit it only see the state. */
function EmailSwitch({ account, guardRef }: { account: AccountRow; guardRef: React.RefObject<(action: () => void) => void> }) {
  const t = useT();
  const { isSuperAdmin } = useMe();
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  if (!isSuperAdmin && account.role !== "user") return <EmailState account={account} />;
  const on = account.receive_emails;
  const toggle = async () => {
    setBusy(true);
    try {
      await api("PATCH", `/users/${account.id}`, {
        username: account.username, name: account.name, role: account.role, active: account.active,
        receive_emails: !on, version: account.version,
      });
      await refresh();
      toast(on ? t(`Đã tắt nhận email cho ${account.name}`, `Muted emails for ${account.name}`)
        : t(`Đã bật nhận email cho ${account.name}`, `Enabled emails for ${account.name}`));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("Không lưu được", "Could not save"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" role="switch" aria-checked={on} disabled={busy}
      aria-label={t(`Email thông báo cho ${account.name}`, `Email alerts for ${account.name}`)}
      title={on ? t("Đang nhận email, bấm để tắt", "Receiving emails, click to mute") : t("Đã tắt email, bấm để bật", "Emails muted, click to turn on")}
      className="flex cursor-pointer items-center py-1 disabled:cursor-wait disabled:opacity-60"
      onClick={(event) => {
        event.stopPropagation();
        // Saving reloads an open panel, so its unsaved changes come first.
        guardRef.current(() => void toggle());
      }}>
      <span aria-hidden className={`flex h-4 w-7 flex-none items-center rounded-full p-0.5 transition-colors ${on ? "justify-end bg-ok" : "justify-start bg-zinc-400"}`}>
        <span className="h-3 w-3 rounded-full bg-white" />
      </span>
    </button>
  );
}

function Accounts({ tabs, guardRef }: { tabs: React.ReactNode; guardRef: React.MutableRefObject<(action: () => void) => void> }) {
  const { lang, t } = useI18n();
  const roleMap = roleLabels(lang);
  const accounts = useAccounts();
  const projects = useProjects();
  const refresh = useRefresh();
  const state = useTableQuery("users.", { q: null, role: roles, no2fa: ["1"] }, ["name", "username", "email", "role", "projects", "two_factor", "receive_emails", "status", "last_login_at"]);
  const { q: query, role, no2fa } = state.values;
  const noTwoFactor = no2fa === "1";
  const options = useTableOptions("users", {
    username: t("Tên đăng nhập", "Username"), email: "Email", role: t("Vai trò", "Role"),
    projects: t("Dự án", "Projects"), two_factor: t("Hai lớp", "2FA"), receive_emails: t("Email thông báo", "Email alerts"),
    status: t("Trạng thái", "Status"), last_login_at: t("Đăng nhập cuối", "Last sign-in"),
  }, state);
  const [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState<AccountWithPassword | null>(null);
  const all = accounts.data ?? [];
  const found = all.filter((account) => (!role || account.role === role) && (!noTwoFactor || !account.two_factor) && matches(query, account.name, account.username, account.email));
  const current = all.find((account) => account.id === selected);
  if (!current) guardRef.current = (fn) => fn();
  const scope = (account: AccountRow) => {
    if (seesAll(account.role)) return t("Mọi dự án", "All projects");
    const names = account.project_ids.map((id) => projects.data?.find((project) => project.id === id)?.name).filter(Boolean);
    return names.length === account.project_ids.length ? names.join(", ") : t(`${account.project_ids.length} dự án`, `${account.project_ids.length} projects`);
  };
  const { sorted, sort, toggle: toggleSort } = useSort(
    found,
    (account, key: "name" | "username" | "email" | "role" | "projects" | "two_factor" | "receive_emails" | "status" | "last_login_at") => {
      switch (key) {
        case "name":
          return account.name;
        case "username":
          return account.username;
        case "email":
          return account.email;
        case "role":
          return roleMap[account.role][0];
        case "projects":
          return scope(account);
        case "two_factor":
          return account.two_factor ? 1 : 0;
        case "receive_emails":
          return account.receive_emails ? 1 : 0;
        case "status":
          return !account.active ? 0 : account.last_login_at ? 2 : 1;
        case "last_login_at":
          return account.last_login_at;
      }
    },
    null,
    state.control,
  );
  const paged = usePagination(sorted, 25, state.pagination);
  const without = all.filter((account) => account.active && !account.two_factor).length;
  return (
    <>
      <Panel className="panel--fill">
        <div className="cluster">
          <div className="flex-1">
            <h1>{t("Người dùng", "Users")}</h1>
            {accounts.data && (
              <p className="text-muted">
                {t(`${all.length} người, ${without} chưa bật xác thực hai lớp`, `${all.length} users, ${without} without 2FA`)}
              </p>
            )}
          </div>
          {options.menu}
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("Thêm người dùng", "Add user")}
          </Button>
        </div>
        {tabs}
        <div className="cluster">
          <SearchInput
            className="!w-[240px]"
            aria-label={t("Tìm người dùng", "Search users")}
            placeholder={t("Tên, tên đăng nhập hoặc email", "Name, username or email")}
            value={query}
            onSearch={(q) => state.update({ q })}
          />
          <Select
            label={t("Mọi vai trò", "All roles")}
            value={role}
            onChange={(v) => {
              state.update({ role: v });
            }}
            options={roles.map((key) => [key, roleMap[key][0]] as const)}
          />
          <Button
            active={noTwoFactor}
            onClick={() => {
              state.update({ no2fa: noTwoFactor ? "" : "1" });
            }}
          >
            {t("Chưa bật hai lớp", "No 2FA")}
          </Button>
        </div>
        <Loaded query={accounts} skeleton="table">
          {() =>
            found.length ? (
              <>
                <div className="table-scroll">
                  <table style={options.style} className={`table user-table min-w-[1118px] ${options.className} ${current ? "is-compact" : ""}`}>
                    <thead>
                      <tr>
                        <SortTh col="name" sort={sort} onSort={toggleSort} className="w-[14%]">{t("Họ tên", "Name")}</SortTh>
                        {options.show("username") && <SortTh col="username" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Tên đăng nhập", "Username")}</SortTh>}
                        {options.show("email") && <SortTh col="email" sort={sort} onSort={toggleSort} className="w-[17%]">Email</SortTh>}
                        {options.show("role") && <SortTh col="role" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Vai trò", "Role")}</SortTh>}
                        {options.show("projects") && <SortTh col="projects" sort={sort} onSort={toggleSort} className="col-flex">{t("Dự án", "Projects")}</SortTh>}
                        {options.show("two_factor") && <SortTh col="two_factor" sort={sort} onSort={toggleSort} className="col-two-factor w-[8%]">{t("Hai lớp", "2FA")}</SortTh>}
                        {options.show("receive_emails") && <SortTh col="receive_emails" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Email thông báo", "Email alerts")}</SortTh>}
                        {options.show("status") && <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[11%]">{t("Trạng thái", "Status")}</SortTh>}
                        {options.show("last_login_at") && <SortTh col="last_login_at" sort={sort} onSort={toggleSort} className="w-[9%]">{t("Đăng nhập cuối", "Last sign-in")}</SortTh>}
                      </tr>
                    </thead>
                    <tbody>
                      {paged.items.map((account) => (
                        <tr
                          key={account.id}
                          data-href=""
                          className={account.id === selected ? "is-selected" : ""}
                          onClick={() => guardRef.current(() => setSelected(account.id === selected ? "" : account.id))}
                        >
                          <th>
                            <ProfileHover userId={account.id}>
                              <button type="button" className="cursor-pointer">{account.name}</button>
                            </ProfileHover>
                          </th>
                          {options.show("username") && <td title={account.username}>{account.username}</td>}
                          {options.show("email") && <td title={account.email}>{account.email}</td>}
                          {options.show("role") && <td>{roleMap[account.role][0]}</td>}
                          {options.show("projects") && <td title={scope(account)}>{scope(account) || <span className="text-muted">{t("Chưa gán", "Unassigned")}</span>}</td>}
                          {options.show("two_factor") && <td className="col-two-factor">{account.two_factor ? <Status tone="ok">{t("Đã bật", "Enabled")}</Status> : <span className="missing">{t("Chưa bật", "Off")}</span>}</td>}
                          {options.show("receive_emails") && <td><EmailSwitch account={account} guardRef={guardRef} /></td>}
                          {options.show("status") && <td>
                            <AccountState account={account} />
                          </td>}
                          {options.show("last_login_at") && <td title={dateTime(account.last_login_at)}>{ago(account.last_login_at)}</td>}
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
                  unit={t("người dùng", "users")}
                />
              </>
            ) : (
              <Empty title={t("Không có ai khớp", "No matching users")} />
            )
          }
        </Loaded>
      </Panel>
      {current && (
        <AccountPanel
          key={`${current.id}-${current.version}`}
          account={current}
          guardRef={guardRef}
          onClose={() => setSelected("")}
          onPassword={setPassword}
        />
      )}
      {adding && (
        <AddUserDialog
          onClose={() => setAdding(false)}
          onCreated={async (created) => {
            await refresh();
            setAdding(false);
            setSelected(created.account.id);
            setPassword(created);
          }}
        />
      )}
      {password && <AccountDelivery result={password} close={() => setPassword(null)} />}
    </>
  );
}

function AddUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: AccountWithPassword) => Promise<void>;
}) {
  const t = useT();
  const contacts = useContacts();
  const [contactId, setContactId] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("user");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const people = (contacts.data ?? []).filter((c) => c.kind === "person" && c.active);
  const picked: Saved<Contact> | undefined = people.find((c) => c.id === contactId);

  const pickContact = (id: string) => {
    setContactId(id);
    const found = people.find((c) => c.id === id);
    if (!found) return;
    setName(found.name);
    if (found.email) setEmail(found.email);
    const local = contactAccount(found);
    if (local) setUsername(local.toLowerCase());
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api<AccountWithPassword>("POST", "/users", {
        name: name.trim(),
        username: username.trim(),
        email: email.trim(),
        role,
      });
      await onCreated(created);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={t("Thêm người dùng", "Add user")} onClose={onClose}>
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        <ErrorMessage error={error} />
        {people.length > 0 && (
          <Picker
            label={t("Điền nhanh từ danh bạ (tùy chọn)", "Auto-fill from catalog (optional)")}
            name="catalog_contact"
            value={contactId}
            onChange={pickContact}
            options={people.map((c) => ({
              id: c.id,
              name: c.name,
              detail: personDetail(contactAccount(c), c.email, c.department),
            }))}
          />
        )}
        {picked && (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-subtle/60 px-3 py-2 text-[12.5px]">
            {(picked.avatar_version ?? 0) > 0 ? (
              <img
                src={`/api/v1/contacts/${picked.id}/avatar?v=${picked.avatar_version}`}
                alt=""
                className="h-9 w-9 flex-none rounded-full border border-border object-cover"
              />
            ) : (
              <span className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-full border border-border bg-surface text-[12px] font-semibold text-muted">
                {picked.name.slice(0, 2).toUpperCase()}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-text">{picked.name}</div>
              <div className="truncate text-muted">
                {(picked.avatar_version ?? 0) > 0
                  ? t("Ảnh đại diện và thông tin từ danh bạ sẽ tự động gắn vào tài khoản mới.", "Catalog avatar and details will be attached automatically.")
                  : [picked.employee_code, picked.department].filter(Boolean).join(" · ") || t("Thông tin đã điền từ danh bạ.", "Filled from catalog.")}
              </div>
            </div>
          </div>
        )}
        <Field label={t("Họ tên", "Full name")} name="name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={200} />
        <Field
          label={t("Tên đăng nhập", "Username")}
          name="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder={t("vd: nguyen.an", "e.g. an.nguyen")}
          hint={t("Chữ không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang.", "Letters, digits, dots, underscores, or hyphens.")}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          required
        />
        <Field label="Email" name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <RoleField value={role} onChange={setRole} />
        <p className="text-muted">
          {t(
            "Nếu đã cấu hình hộp thư, hệ thống sẽ gửi mật khẩu tạm tới địa chỉ trên. Nếu email hoặc tên đăng nhập trùng danh bạ, avatar sẽ tự động được đồng bộ.",
            "If a mailbox is configured, the temporary password will be emailed. Matching catalog contacts automatically sync their avatar.",
          )}
        </p>
        <div className="cluster pt-1">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("Đang tạo…", "Creating…") : t("Tạo tài khoản", "Create account")}
          </Button>
          <Button disabled={busy} onClick={onClose}>
            {t("Hủy", "Cancel")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RoleField({ value, disabled, onChange }: { value: Role; disabled?: boolean; onChange?: (role: Role) => void }) {
  const { lang, t } = useI18n();
  const roleMap = roleLabels(lang);
  const { isSuperAdmin } = useMe();
  const [role, setRole] = useState(value);
  const choices = isSuperAdmin ? roles : roles.filter((key) => key === "user" || key === value);
  return (
    <SelectField
      label={t("Vai trò", "Role")}
      name="role"
      value={role}
      disabled={disabled}
      onChange={(event) => {
        setRole(event.target.value as Role);
        onChange?.(event.target.value as Role);
      }}
      hint={disabled ? t("Bạn không thể tự đổi vai trò của mình.", "You cannot change your own role.") : roleMap[role][1]}
    >
      {choices.map((key) => (
        <option key={key} value={key}>
          {roleMap[key][0]}
        </option>
      ))}
    </SelectField>
  );
}

/** On a short screen the confirmation can open below the visible part of the panel. */
const reveal = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: "nearest" });

function AccountPanel({
  account,
  guardRef,
  onClose,
  onPassword,
}: {
  account: AccountRow;
  guardRef: React.MutableRefObject<(action: () => void) => void>;
  onClose: () => void;
  onPassword: (value: AccountWithPassword) => void;
}) {
  const { lang, t } = useI18n();
  const roleMap = roleLabels(lang);
  const { user, isSuperAdmin, can, canAssignProjectOwner, canAssignProjectBo } = useMe();
  const refresh = useRefresh();
  const projects = useProjects();
  const groups = useGroups();

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(account.name);
  const [username, setUsername] = useState(account.username);
  const [role, setRole] = useState(account.role);
  const [receiveEmails, setReceiveEmails] = useState(account.receive_emails);
  const [selection, setSelection] = useState(account.project_ids);
  // Account rows only contain IDs. Use membership roles, not the project's suggested contacts.
  const checkRoles = editing && can("projects.edit") && !seesAll(role) && !canAssignProjectOwner && account.project_ids.length > 0;
  const profile = useProfileDetail({ userId: checkRoles ? account.id : undefined });
  const membership = new Map(profile.data?.projects.map((project) => [project.id, project.member_role]));
  const lockedProjects = new Set(checkRoles ? account.project_ids.filter((id) => {
    const memberRole = membership.get(id);
    if (!memberRole || memberRole === "owner") return true;
    return memberRole !== "member" && !canAssignProjectBo(id);
  }) : []);
  const chosen = [...new Set([...selection, ...lockedProjects])];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirmAction, setConfirmAction] = useState<"reset-password" | "lock" | "delete" | "reset-2fa" | null>(null);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const runAccountAction = async (fn: () => Promise<void>) => {
    setActing(true);
    setActionError(null);
    try {
      await fn();
      setConfirmAction(null);
    } catch (err) {
      setActionError(err);
    } finally {
      setActing(false);
    }
  };

  const me = account.id === user.id;
  const manages = isSuperAdmin || account.role === "user";
  const own = groups.data?.filter((group) => group.user_ids.includes(account.id)) ?? [];
  const projectsChanged = can("projects.edit") && [...chosen].sort().join() !== [...account.project_ids].sort().join();
  const dirty =
    editing &&
    (name !== account.name ||
      username !== account.username ||
      role !== account.role ||
      receiveEmails !== account.receive_emails ||
      (!seesAll(role) && projectsChanged));

  const update = (change: Partial<Pick<AccountRow, "username" | "name" | "role" | "active" | "receive_emails">>) =>
    api("PATCH", `/users/${account.id}`, {
      username: account.username,
      name: account.name,
      role: account.role,
      active: account.active,
      receive_emails: account.receive_emails,
      version: account.version,
      ...change,
    });

  const ask = (action: NonNullable<typeof confirmAction>) => {
    setActionError(null);
    setConfirmAction(confirmAction === action ? null : action);
  };
  const unlock = () => void runAccountAction(async () => {
    await update({ active: true });
    await refresh();
    toast(t(`Đã mở khóa ${account.name}`, `Unlocked ${account.name}`));
  });
  const toggleEmails = () => {
    const next = !account.receive_emails;
    void runAccountAction(async () => {
      await update({ receive_emails: next });
      await refresh();
      toast(
        next
          ? t(`Đã bật nhận email cho ${account.name}`, `Enabled emails for ${account.name}`)
          : t(`Đã tắt nhận email cho ${account.name}`, `Muted emails for ${account.name}`),
      );
    });
  };
  const confirmation = confirmAction && (
    <div role="alertdialog" ref={reveal} className="flex flex-col gap-2.5 rounded-lg border border-border bg-subtle p-3">
      <p className="text-[13px] leading-relaxed">
        {confirmAction === "reset-password" &&
          t(
            "Cấp mật khẩu tạm và gửi qua email nếu đã cấu hình? Mọi phiên đăng nhập sẽ kết thúc.",
            "Issue a temporary password and email it if configured? All sessions will end.",
          )}
        {confirmAction === "lock" &&
          t(
            "Khóa tài khoản này? Người dùng bị đăng xuất ngay và không vào lại được.",
            "Lock this account? The user will be signed out immediately and unable to sign back in.",
          )}
        {confirmAction === "delete" &&
          t(
            `Xóa vĩnh viễn tài khoản ${account.username}? Không hoàn tác được. Lịch sử thao tác vẫn được giữ.`,
            `Permanently delete ${account.username}? This cannot be undone. Their activity history is kept.`,
          )}
        {confirmAction === "reset-2fa" &&
          t(
            "Đặt lại xác thực hai lớp? Lần đăng nhập tới, người này phải quét mã QR mới.",
            "Reset 2FA? On next sign-in, this user must scan a new QR code.",
          )}
      </p>
      <ErrorMessage error={actionError} />
      <div className="cluster">
        <Button
          variant={confirmAction === "lock" || confirmAction === "delete" ? "danger" : "primary"}
          disabled={acting}
          onClick={() => {
            if (confirmAction === "reset-password") {
              void runAccountAction(async () => {
                const result = await api<AccountWithPassword>("POST", `/users/${account.id}/reset-password`);
                await refresh();
                onPassword(result);
              });
            } else if (confirmAction === "lock") {
              void runAccountAction(async () => {
                await update({ active: false });
                await refresh();
                toast(t(`Đã khóa ${account.name}`, `Locked ${account.name}`));
              });
            } else if (confirmAction === "delete") {
              void runAccountAction(async () => {
                await api("DELETE", `/users/${account.id}`);
                onClose();
                await refresh();
                toast(t(`Đã xóa ${account.name}`, `Deleted ${account.name}`));
              });
            } else if (confirmAction === "reset-2fa") {
              void runAccountAction(async () => {
                await api("POST", `/users/${account.id}/reset-2fa`);
                await refresh();
                toast(t("Đã đặt lại xác thực hai lớp", "2FA has been reset"));
              });
            }
          }}
        >
          {acting
            ? t("Đang xử lý…", "Working…")
            : confirmAction === "reset-password"
              ? t("Xác nhận cấp lại", "Confirm reset")
              : confirmAction === "lock"
                ? t("Xác nhận khóa", "Confirm lock")
                : confirmAction === "delete"
                  ? t("Xác nhận xóa", "Confirm delete")
                  : t("Xác nhận đặt lại", "Confirm reset")}
        </Button>
        <Button disabled={acting} onClick={() => setConfirmAction(null)}>
          {t("Hủy", "Cancel")}
        </Button>
      </div>
    </div>
  );

  const resetDraft = () => {
    setName(account.name);
    setUsername(account.username);
    setRole(account.role);
    setReceiveEmails(account.receive_emails);
    setSelection(account.project_ids);
    setError(null);
    setEditing(false);
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    if (!name.trim()) {
      setError(new Error(t("Họ tên không được để trống.", "Name is required.")));
      return false;
    }
    setSaving(true);
    try {
      await update({ username: username.trim(), name: name.trim(), role, receive_emails: receiveEmails });
      if (!seesAll(role) && projectsChanged) {
        await api("PUT", `/users/${account.id}/projects`, { project_ids: chosen });
      }
      await refresh();
      toast(t(`Đã lưu ${name.trim()}`, `Saved ${name.trim()}`));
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

  const projectNames = seesAll(account.role)
    ? t("Mọi dự án", "All projects")
    : account.project_ids.some((id) => !projects.data?.some((project) => project.id === id))
      ? t(`${account.project_ids.length} dự án`, `${account.project_ids.length} projects`)
      : account.project_ids
        .map((pid) => projects.data?.find((p) => p.id === pid)?.name)
        .filter(Boolean)
        .join(", ") || t("Chưa gán", "Unassigned");

  return (
    <>
      <QuickPanel
        label={t(`Tài khoản ${account.name}`, `Account ${account.name}`)}
        title={account.name}
        status={<AccountState account={account} />}
        actions={manages && !editing && (
          <Button small onClick={() => setEditing(true)}>
            <Icon name="edit" size={13} />
            {t("Chỉnh sửa", "Edit")}
          </Button>
        )}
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
              <label htmlFor="acc-name">
                {t("Họ tên", "Full name")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input
                id="acc-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
                autoFocus
              />
            </div>
            <div className="form-field">
              <label htmlFor="acc-username">
                {t("Tên đăng nhập", "Username")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input
                id="acc-username"
                className="input"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={64}
              />
            </div>
            <RoleField value={role} disabled={me} onChange={setRole} />
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
              <input
                type="checkbox"
                className="checkbox mt-0.5"
                checked={receiveEmails}
                onChange={(event) => setReceiveEmails(event.target.checked)}
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{t("Nhận email thông báo", "Receive notification emails")}</span>
                <span className="text-muted text-[12px]">
                  {t(
                    "Tắt nếu quản trị viên/người dùng không muốn nhận email thông báo tự động. Mã OTP và đặt lại mật khẩu vẫn gửi bình thường.",
                    "Turn off to silence automated notification emails. Login OTPs and password resets are still sent.",
                  )}
                </span>
              </span>
            </label>
            {seesAll(role) ? (
              <p className="text-muted">{t("Vai trò này xem được mọi dự án.", "This role can view all projects.")}</p>
            ) : can("projects.edit") && (
              <fieldset>
                <legend className="pb-1 font-semibold">{t("Dự án được xem", "Visible projects")}</legend>
                {checkRoles && <ErrorMessage error={profile.error} />}
                <div className="max-h-52 overflow-auto rounded-md border border-border px-2.5 py-1">
                  {projects.data?.map((project) => (
                    <label key={project.id} className="flex cursor-pointer items-center gap-2 py-1">
                      <input
                        type="checkbox"
                        className="checkbox"
                        disabled={lockedProjects.has(project.id)}
                        checked={chosen.includes(project.id)}
                        onChange={() => setSelection(chosen.includes(project.id) ? selection.filter((id) => id !== project.id) : [...selection, project.id])}
                      />
                      <span className="truncate">{project.name}</span>
                      {lockedProjects.has(project.id) && <Icon name="lock" size={13} />}
                    </label>
                  ))}
                  {!projects.data?.length && <p className="text-muted">{t("Chưa có dự án nào.", "No projects yet.")}</p>}
                </div>
              </fieldset>
            )}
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
            {!manages && (
              <p className="text-muted">{t("Chỉ Super Admin mới sửa được tài khoản này.", "Only a Super Admin can change this account.")}</p>
            )}
            <div>
              <Row label={t("Tên đăng nhập", "Username")}>{account.username}</Row>
              <Row label="Email">{account.email}</Row>
              <Row label={t("Vai trò", "Role")}>{roleMap[account.role][0]}</Row>
              <Row label={t("Dự án", "Projects")}>{projectNames}</Row>
              <Row label={t("Nhóm quyền", "Permission groups")}>{own.map((group) => group.name).join(", ")}</Row>
              <Row label={t("Hai lớp", "2FA")}>{account.two_factor ? t("Đã bật", "Enabled") : t("Chưa bật", "Off")}</Row>
              <Row label={t("Email thông báo", "Email alerts")}>
                <span className="inline-flex items-center gap-2.5">
                  <EmailState account={account} />
                  {manages && (
                    <Button small disabled={acting} onClick={toggleEmails}
                      aria-label={account.receive_emails ? t("Tắt email thông báo", "Turn off email alerts") : t("Bật email thông báo", "Turn on email alerts")}>
                      {account.receive_emails ? t("Tắt", "Turn off") : t("Bật", "Turn on")}
                    </Button>
                  )}
                </span>
              </Row>
              <Row label={t("Tạo ngày", "Created")}>{date(account.created_at)}</Row>
              <Row label={t("Đăng nhập cuối", "Last sign-in")}>{account.last_login_at ? dateTime(account.last_login_at) : t("Chưa có", "Never")}</Row>
            </div>
            {!confirmAction && <ErrorMessage error={actionError} />}
            {!me && isSuperAdmin && account.active && (
              <Button disabled={acting} onClick={() => void runAccountAction(() => startViewAs(account.id))}
                title={t("Xem ứng dụng đúng như người này thấy, không sửa được gì", "See the app exactly as this person does, without changing anything")}>
                <Icon name="eye" size={14} />
                {t("Xem bằng tài khoản này", "View as this account")}
              </Button>
            )}
            {!me && manages && (
              <>
                <section className="flex flex-col gap-2.5 border-t border-border pt-3.5">
                  <h3 className="text-[12px] font-semibold text-muted">{t("Đăng nhập", "Sign-in")}</h3>
                  <div className={`grid gap-2 ${account.two_factor ? "grid-cols-2" : ""}`}>
                    <Button active={confirmAction === "reset-password"} disabled={acting} onClick={() => ask("reset-password")}>
                      <KeyRound size={14} />
                      {t("Cấp lại mật khẩu", "Reset password")}
                    </Button>
                    {account.two_factor && (
                      <Button active={confirmAction === "reset-2fa"} disabled={acting} onClick={() => ask("reset-2fa")}>
                        <ShieldOff size={14} />
                        {t("Đặt lại hai lớp", "Reset 2FA")}
                      </Button>
                    )}
                  </div>
                  {(confirmAction === "reset-password" || confirmAction === "reset-2fa") && confirmation}
                </section>
                <section className="flex flex-col gap-2.5 border-t border-border pt-3.5">
                  <h3 className="text-[12px] font-semibold text-muted">{t("Tài khoản", "Account")}</h3>
                  <div className="grid grid-cols-2 gap-2">
                    {/* Locking can be undone, so only deleting is red. */}
                    <Button active={confirmAction === "lock"} disabled={acting}
                      title={account.active ? t("Khóa tài khoản", "Lock account") : t("Mở khóa tài khoản", "Unlock account")}
                      onClick={account.active ? () => ask("lock") : unlock}>
                      {account.active ? <Lock size={14} /> : <Unlock size={14} />}
                      {account.active ? t("Khóa", "Lock") : t("Mở khóa", "Unlock")}
                    </Button>
                    <Button variant="danger" active={confirmAction === "delete"} disabled={acting}
                      title={t("Xóa tài khoản", "Delete account")} onClick={() => ask("delete")}>
                      <Trash2 size={14} />
                      {t("Xóa", "Delete")}
                    </Button>
                  </div>
                  {(confirmAction === "lock" || confirmAction === "delete") && confirmation}
                </section>
              </>
            )}
          </>
        )}
      </QuickPanel>
      <PreserveEditor value={({ currentLocation, nextLocation }) => {
        if (currentLocation.pathname !== nextLocation.pathname || currentLocation.hash !== nextLocation.hash) return false;
        const other = (search: string) => {
          const params = new URLSearchParams(search);
          for (const key of ["q", "role", "no2fa", "sort", "page", "size"]) params.delete("users." + key);
          return params.toString();
        };
        return currentLocation.search !== nextLocation.search && other(currentLocation.search) === other(nextLocation.search);
      }}>{modal}</PreserveEditor>
    </>
  );
}

/** Roles are fixed; groups add permissions on top. */
function Groups({ tabs }: { tabs: React.ReactNode }) {
  const { lang, t } = useI18n();
  const roleMap = roleLabels(lang);
  const perms = permissionGroups(lang);
  const { isSuperAdmin } = useMe();
  const groups = useGroups();
  const [editing, setEditing] = useState<GroupRow | "new" | null>(null);
  const list = groups.data ?? [];
  return (
    <Panel>
      <div className="cluster">
        <div className="flex-1">
          <h1>{t("Phân quyền", "Permissions")}</h1>
          <p className="text-muted">
            {t("Mỗi người có một vai trò. Cần thêm quyền thì cho người đó vào một nhóm, không cần đổi vai trò.", "Every user has a base role. To grant extra permissions, add them to a group without changing their role.")}
          </p>
        </div>
        {isSuperAdmin && (
          <Button variant="primary" onClick={() => setEditing("new")}>
            {t("Thêm nhóm quyền", "Add permission group")}
          </Button>
        )}
      </div>
      {tabs}
      <Loaded query={groups} skeleton="table">
        {() => (
          <div className="overflow-x-auto">
            <table className="table role-matrix">
              <thead>
                <tr>
                  <th className="w-[230px]">{t("Quyền", "Permission")}</th>
                  {roles.map((role) => (
                    <th key={role} title={roleMap[role][1]}>
                      {roleMap[role][0]}
                    </th>
                  ))}
                  {list.map((group) => (
                    <th key={group.id}>
                      {isSuperAdmin ? (
                        <button type="button" className="link text-left" onClick={() => setEditing(group)}>
                          {group.name}
                        </button>
                      ) : (
                        group.name
                      )}
                      <span className="block font-normal text-muted">{t(`nhóm, ${group.user_ids.length} người`, `group, ${group.user_ids.length} members`)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {perms.map(([title, permissions]) => [
                  <tr key={title} className="role-matrix__group">
                    <th colSpan={1 + roles.length + list.length}>{title}</th>
                  </tr>,
                  ...permissions.map(([key, name]) => (
                    <tr key={key}>
                      <th className="!font-normal">{name}</th>
                      {roles.map((role) => (
                        <td key={role}>
                          <Allowed yes={ROLE_PERMISSIONS[role](key)} own={!seesAll(role) && key === "projects.view"} />
                        </td>
                      ))}
                      {list.map((group) => (
                        <td key={group.id}>
                          <Allowed yes={canGrantThroughGroup(key) && group.permissions.includes(key)} />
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
        {t(
          "Quyền của nhóm chỉ áp dụng cho các dự án mà người dùng được xem. Chỉ Super Admin và Admin Dự án được truy cập thông tin đăng nhập server, hướng dẫn truy cập và tệp khóa, chứng chỉ SSL trên toàn hệ thống. Owner và BO chỉ được truy cập trong dự án mình quản lý. Nhóm quyền không thể cấp quyền truy cập này.",
          "Group permissions apply only to projects the user can see. Only Super Admins and Project Admins can access server credentials, access instructions and SSL key and certificate files across all projects. Owners and BOs have access only in their own projects. Permission groups cannot grant this access.",
        )}
      </p>
      {editing && <GroupDialog key={editing === "new" ? "new" : editing.id} group={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function Allowed({ yes, own }: { yes: boolean; own?: boolean }) {
  const t = useT();
  if (own) return <Status tone="off">{t("Dự án được chọn", "Assigned projects")}</Status>;
  return yes ? <Status tone="ok">{t("Có", "Yes")}</Status> : <span className="text-muted">{t("Không", "No")}</span>;
}

function GroupDialog({ group, onClose }: { group: GroupRow | null; onClose: () => void }) {
  const { lang, t } = useI18n();
  const perms = permissionGroups(lang)
    .map(([title, items]) => [title, items.filter(([key]) => canGrantThroughGroup(key))] as const)
    .filter(([, items]) => items.length > 0);
  const refresh = useRefresh();
  const accounts = useAccounts();
  const [permissions, setPermissions] = useState<Permission[]>(() => group?.permissions.filter(canGrantThroughGroup) ?? []);
  const [members, setMembers] = useState(group?.user_ids ?? []);
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);
  const done = async (text: string) => {
    await refresh();
    toast(text);
    onClose();
  };
  return (
    <Dialog title={group ? t(`Nhóm ${group.name}`, `Group ${group.name}`) : t("Thêm nhóm quyền", "Add permission group")} wide onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async ({ name = "" }) => {
          let id = group?.id;
          if (group) await api("PATCH", `/groups/${group.id}`, { name, permissions, version: group.version });
          else id = (await api<{ id: string }>("POST", "/groups", { name, permissions })).id;
          await api("PUT", `/groups/${id}/members`, { user_ids: members });
          await done(t(`Đã lưu nhóm ${name}, có hiệu lực ngay`, `Saved group ${name}, effective immediately`));
        }}
      >
        <Field label={t("Tên nhóm", "Group name")} name="name" defaultValue={group?.name} placeholder={t("vd: Trưởng dự án", "e.g. Project Lead")} required maxLength={100} autoFocus={!group} />
        <div className="form-grid">
          {perms.map(([title, items]) => (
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
          <legend className="pb-1 font-semibold">{t("Người trong nhóm", "Group members")}</legend>
          <div className="grid max-h-44 grid-cols-[repeat(auto-fill,minmax(220px,1fr))] overflow-auto rounded-sm border border-border px-2.5 py-1">
            {accounts.data
              ?.filter((account) => account.role !== "superadmin" && (account.active || members.includes(account.id)))
              .map((account) => (
                <label key={account.id} className="flex min-w-0 cursor-pointer items-center gap-2 py-1" title={account.email}>
                  <input type="checkbox" checked={members.includes(account.id)} onChange={() => setMembers(toggle(members, account.id))} />
                  <span className="truncate">{[account.name, `@${account.username}`].join(" · ")}</span>
                </label>
              ))}
          </div>
        </fieldset>
      </Form>
      {group && (
        <div className="border-t border-border pt-3.5">
          <ActionButton
            variant="danger"
            ask={t("Xóa nhóm này? Người trong nhóm mất các quyền trên ngay.", "Delete this group? Members will lose these permissions immediately.")}
            action={async () => {
              await api("DELETE", `/groups/${group.id}?version=${group.version}`);
              await done(t("Đã xóa nhóm", "Group deleted"));
            }}
          >
            {t("Xóa nhóm", "Delete group")}
          </ActionButton>
        </div>
      )}
    </Dialog>
  );
}

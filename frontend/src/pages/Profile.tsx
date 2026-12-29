import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api/client";
import { useProjects } from "../api/queries";
import type { Session } from "../api/types";
import { AvatarCropDialog } from "../components/AvatarCropDialog";
import { Icon } from "../components/Icon";
import { toast } from "../components/toast";
import { ActionButton, Button, Dialog, Field, Form, Loaded, Status, Tabs } from "../components/ui";
import { ago } from "../lib/format";
import { type Lang, getLang, useI18n } from "../lib/i18n";
import { permissionGroups, roleLabels } from "../lib/labels";
import { switchTheme, usePreference } from "../lib/store";
import { useMe } from "../me";
import { ChangePasswordForm, TwoFactorForm, useReloadMe } from "./SignIn";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "?";
  const last = parts.at(-1);
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ""}${last[0] ?? ""}`.toUpperCase();
}

/** "Chrome trên Windows" / "Chrome on Windows" from the long string browsers send. */
export function device(agent: string, lang: Lang = getLang()) {
  const browser = [
    ["Edg/", "Edge"],
    ["OPR/", "Opera"],
    ["Firefox/", "Firefox"],
    ["Chrome/", "Chrome"],
    ["Safari/", "Safari"],
  ].find(([mark = ""]) => agent.includes(mark))?.[1];
  const system = [
    ["Android", "Android"],
    ["iPhone", "iPhone"],
    ["iPad", "iPad"],
    ["Windows", "Windows"],
    ["Mac OS", "macOS"],
    ["Linux", "Linux"],
  ].find(([mark = ""]) => agent.includes(mark))?.[1];
  return browser && system
    ? lang === "en"
      ? `${browser} on ${system}`
      : `${browser} trên ${system}`
    : browser || agent.slice(0, 60) || (lang === "en" ? "Unknown device" : "Không rõ thiết bị");
}

export function Profile() {
  const { lang, setLang, t } = useI18n();
  const { user, can, isProjectEditor, isProjectOwner } = useMe();
  const reload = useReloadMe();
  const projects = useProjects();
  const [theme] = usePreference("theme");
  const [side, setSide] = usePreference("side");
  const [tab, setTab] = useState<"security" | "appearance" | "permissions">("security");
  const [displayName, setDisplayName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [dialog, setDialog] = useState<"password" | "two-factor" | "no-two-factor" | "avatar" | null>(null);
  const close = () => setDialog(null);
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => api<Session[]>("GET", "/auth/sessions") });
  const others = sessions.data?.filter((session) => !session.current) ?? [];
  const roles = roleLabels(lang);
  const granted = permissionGroups(lang)
    .flatMap(([, items]) => items)
    .filter(([key]) => can(key));
  const managedProjects = (projects.data ?? []).filter((project) => isProjectEditor(project.id));
  const nameDirty = displayName.trim().length > 0 && displayName.trim() !== user.name;

  const saveProfile = async () => {
    if (!nameDirty) return;
    setSavingName(true);
    try {
      await api("PATCH", "/auth/profile", { name: displayName.trim() });
      await reload();
      toast(t("Đã lưu hồ sơ", "Profile saved"));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("Không lưu được hồ sơ", "Could not save profile"));
    } finally {
      setSavingName(false);
    }
  };

  return (
    <div className="profile-shell">
      <div>
        <h1>{t("Hồ sơ cá nhân", "Profile")}</h1>
        <p className="text-muted">
          {t("Quản lý thông tin hiển thị, ảnh đại diện và cài đặt tài khoản của bạn.", "Control how your account appears in the sidebar and manage your account settings.")}
        </p>
      </div>

      {/* Hero Cover Banner + Overlapping Identity Card */}
      <section className="profile-hero">
        <div className="profile-hero__banner" aria-hidden="true" />
        <div className="profile-hero__card">
          <div className="flex flex-col items-center gap-2.5">
            <div className="relative">
              <button
                type="button"
                className="profile-avatar profile-avatar--lg profile-avatar--btn"
                title={t("Đổi ảnh đại diện", "Change avatar")}
                onClick={() => setDialog("avatar")}
              >
                {user.avatar_version > 0 ? (
                  <img src={`/api/v1/users/${user.id}/avatar?v=${user.avatar_version}`} alt={user.name} className="h-full w-full rounded-full object-cover" />
                ) : (
                  initials(user.name)
                )}
              </button>
              <button
                type="button"
                className="profile-avatar__cam"
                title={t("Tải ảnh lên", "Upload photo")}
                aria-label={t("Tải ảnh lên", "Upload photo")}
                onClick={() => setDialog("avatar")}
              >
                <Icon name="camera" size={14} />
              </button>
            </div>
            <Button small onClick={() => setDialog("avatar")}>
              <Icon name="camera" size={13} />
              {user.avatar_version > 0 ? t("Chỉnh sửa ảnh", "Edit photo") : t("Tải ảnh lên", "Upload photo")}
            </Button>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="!text-[20px] !leading-7">{user.name}</h1>
              <span className="tag">{roles[user.role][0]}</span>
              <Status tone={user.two_factor ? "ok" : "warn"}>{user.two_factor ? t("2FA đã bật", "2FA on") : t("2FA chưa bật", "2FA off")}</Status>
            </div>
            <p className="mt-0.5 text-muted">{user.email}</p>
            <p className="mt-2 text-[12px] text-muted">
              {t("Bấm vào ảnh đại diện để tải ảnh mới (tối đa 5 MB) hoặc kéo căn lại vị trí.", "Click the avatar to upload a new image (max 5 MB) or reposition your current photo.")}
            </p>
          </div>
        </div>
      </section>

      {/* Inline Display Name & Email Form */}
      <section className="profile-card">
        <div className="profile-card__body !p-5">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-4">
            <div className="form-field">
              <label htmlFor="profile-display-name">{t("Tên hiển thị", "Display name")}</label>
              <input
                id="profile-display-name"
                className="input"
                maxLength={100}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <span className="text-[12px] text-muted">
                {t("Hiển thị ở chân thanh điều hướng và lịch sử thao tác.", "Shown in the sidebar account footer and activity history.")}
              </span>
            </div>
            <div className="form-field">
              <label htmlFor="profile-username">{t("Tên đăng nhập", "Username")}</label>
              <input id="profile-username" className="input" value={user.username} readOnly />
              <span className="text-[12px] text-muted">
                {t("Dùng để đăng nhập, do quản trị viên quản lý.", "Used to sign in; managed by your administrator.")}
              </span>
            </div>
            <div className="form-field">
              <label htmlFor="profile-email">Email</label>
              <input id="profile-email" className="input" value={user.email} readOnly />
              <span className="text-[12px] text-muted">
                {t("Email được quản trị viên quản lý và chỉ đọc tại đây.", "Email is managed by your administrator and is read-only here.")}
              </span>
            </div>
          </div>
          <div className="flex justify-end pt-1">
            <Button variant="primary" disabled={!nameDirty || savingName} onClick={() => void saveProfile()}>
              <Icon name="save" size={14} />
              {savingName ? t("Đang lưu…", "Saving…") : t("Lưu hồ sơ", "Save profile")}
            </Button>
          </div>
        </div>
      </section>

      {/* Tabbed Settings Card */}
      <section className="profile-card flex min-w-0 flex-col">
        <div className="px-5 pt-3">
          <Tabs
            label={t("Cài đặt tài khoản", "Account settings")}
            value={tab}
            onChange={setTab}
            items={[
              ["security", t("Bảo mật & Phiên", "Security & Sessions")],
              ["appearance", t("Hiển thị", "Appearance")],
              ["permissions", t("Quyền của bạn", "Permissions")],
            ]}
          />
        </div>

        <div key={tab} className="swap profile-card__body !p-5 !gap-5">
          {tab === "security" && (
            <>
              <div>
                <h2 className="mb-1">{t("Bảo mật", "Security")}</h2>
                <p className="mb-3 text-muted">{t("Quản lý mật khẩu và xác thực hai lớp cho tài khoản của bạn.", "Manage your password and two-factor authentication.")}</p>
                <div className="profile-row">
                  <div>
                    <b>{t("Mật khẩu", "Password")}</b>
                    <p className="text-muted">{t("Đổi mật khẩu sẽ đăng xuất các thiết bị khác.", "Changing your password signs out all other devices.")}</p>
                  </div>
                  <Button onClick={() => setDialog("password")}>{t("Đổi mật khẩu", "Change password")}</Button>
                </div>
                <div className="profile-row">
                  <div>
                    <b>{t("Xác thực hai lớp (2FA)", "Two-factor authentication (2FA)")}</b>
                    <p className="text-muted">
                      <Status tone={user.two_factor ? "ok" : "warn"}>{user.two_factor ? t("Đã bật", "Enabled") : t("Chưa bật", "Not enabled")}</Status>
                    </p>
                  </div>
                  {user.two_factor ? (
                    <Button onClick={() => setDialog("no-two-factor")}>{t("Tắt", "Disable")}</Button>
                  ) : (
                    <Button variant="primary" onClick={() => setDialog("two-factor")}>
                      {t("Bật ngay", "Enable")}
                    </Button>
                  )}
                </div>
                <div className="profile-row">
                  <div>
                    <b>{t("Nhận email thông báo", "Notification emails")}</b>
                    <p className="text-muted">
                      {t(
                        "Tắt nếu bạn không muốn nhận email thông báo tự động (yêu cầu tài khoản, dự án, lỗ hổng, thiết bị, nhắc hạn). Mã OTP và đặt lại mật khẩu vẫn được gửi.",
                        "Turn off to mute automated notifications (account requests, projects, vulnerabilities, devices, reminders). Login OTPs and password resets are still sent.",
                      )}
                    </p>
                  </div>
                  <ActionButton
                    action={async () => {
                      const next = !user.receive_emails;
                      await api("PATCH", "/auth/profile", { name: user.name, receive_emails: next });
                      await reload();
                      toast(next ? t("Đã bật nhận email thông báo", "Notification emails enabled") : t("Đã tắt email thông báo", "Notification emails muted"));
                    }}
                  >
                    {user.receive_emails ? t("Tắt thông báo", "Mute emails") : t("Bật thông báo", "Enable emails")}
                  </ActionButton>
                </div>
              </div>

              <div className="border-t border-border pt-4">
                <div className="cluster mb-2">
                  <div className="flex-1">
                    <h2>{t("Phiên đăng nhập", "Sessions")}</h2>
                    <p className="text-muted">{t("Thấy thiết bị lạ thì đăng xuất nó và đổi mật khẩu.", "If you see an unfamiliar device, sign it out and change your password.")}</p>
                  </div>
                  {others.length > 1 && (
                    <ActionButton
                      small
                      ask={t("Đăng xuất mọi thiết bị khác?", "Sign out all other devices?")}
                      action={async () => {
                        await Promise.all(others.map((session) => api("DELETE", `/auth/sessions/${session.id}`)));
                        await sessions.refetch();
                        toast(t("Đã đăng xuất mọi thiết bị khác", "Signed out all other devices"));
                      }}
                    >
                      {t("Đăng xuất thiết bị khác", "Sign out other devices")}
                    </ActionButton>
                  )}
                </div>
                <Loaded query={sessions}>
                  {(data) => (
                    <div>
                      {data.map((session) => (
                        <div key={session.id} className="profile-row">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <b>{device(session.user_agent, lang)}</b>
                              {session.current && <span className="tag">{t("Phiên này", "This session")}</span>}
                            </div>
                            <span className="block text-muted">
                              <span className="mono">{session.ip}</span>
                              {!session.current && t(` · dùng lần cuối ${ago(session.last_seen_at)}`, ` · last active ${ago(session.last_seen_at)}`)}
                            </span>
                          </div>
                          {!session.current && (
                            <ActionButton
                              small
                              action={async () => {
                                await api("DELETE", `/auth/sessions/${session.id}`);
                                await sessions.refetch();
                                toast(t("Đã đăng xuất thiết bị đó", "Device signed out"));
                              }}
                            >
                              {t("Đăng xuất", "Sign out")}
                            </ActionButton>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Loaded>
              </div>
            </>
          )}

          {tab === "appearance" && (
            <div>
              <h2 className="mb-1">{t("Hiển thị", "Appearance")}</h2>
              <p className="mb-3 text-muted">{t("Tùy chọn giao diện được lưu riêng trên trình duyệt này.", "Interface preferences are saved locally in this browser.")}</p>
              <div className="profile-row">
                <b>{t("Ngôn ngữ", "Language")}</b>
                <div className="profile-seg" role="group" aria-label={t("Ngôn ngữ", "Language")}>
                  <button type="button" className={lang === "vi" ? "is-active" : ""} onClick={() => setLang("vi")}>
                    Tiếng Việt
                  </button>
                  <button type="button" className={lang === "en" ? "is-active" : ""} onClick={() => setLang("en")}>
                    English
                  </button>
                </div>
              </div>
              <div className="profile-row">
                <b>{t("Màu nền", "Theme")}</b>
                <div className="profile-seg" role="group" aria-label={t("Màu nền", "Theme")}>
                  {(
                    [
                      ["", t("Theo máy", "System")],
                      ["light", t("Sáng", "Light")],
                      ["dark", t("Tối", "Dark")],
                    ] as const
                  ).map(([key, name]) => (
                    <button
                      key={key}
                      type="button"
                      className={theme === key ? "is-active" : ""}
                      onClick={(event) => switchTheme(key, { x: event.clientX, y: event.clientY })}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>
              <div className="profile-row">
                <b>{t("Menu trái", "Sidebar")}</b>
                <div className="profile-seg" role="group" aria-label={t("Menu trái", "Sidebar")}>
                  <button type="button" className={side === "0" ? "is-active" : ""} onClick={() => setSide("0")}>
                    {t("Thu gọn", "Collapsed")}
                  </button>
                  <button type="button" className={side !== "0" ? "is-active" : ""} onClick={() => setSide("1")}>
                    {t("Mở rộng", "Expanded")}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "permissions" && (
            <div className="flex flex-col gap-4">
              <div>
                <h2 className="mb-1">{t("Quyền của bạn", "Your permissions")}</h2>
                <p className="text-muted">{roles[user.role][1]}</p>
              </div>
              {managedProjects.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-muted">{t("Vai trò dự án", "Project roles")}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {managedProjects.map((project) => (
                      <span key={project.id} className="tag">
                        {project.name} · {isProjectOwner(project.id) ? "Owner" : "BO"}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {granted.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {granted.map(([key, name]) => (
                    <span key={key} className="tag">
                      {name}
                    </span>
                  ))}
                </div>
              ) : (
                managedProjects.length === 0 && (
                  <p className="text-muted">{t("Bạn xem được các dự án và thiết bị được giao cho mình.", "You can view projects and devices assigned to you.")}</p>
                )
              )}
            </div>
          )}
        </div>
      </section>

      {dialog === "password" && (
        <Dialog title={t("Đổi mật khẩu", "Change password")} onClose={close}>
          <p className="text-muted">{t("Các thiết bị khác sẽ bị đăng xuất.", "Other devices will be signed out.")}</p>
          <ChangePasswordForm
            actions={<Button onClick={close}>{t("Hủy", "Cancel")}</Button>}
            onDone={async () => {
              await Promise.all([reload(), sessions.refetch()]);
              toast(t("Đã đổi mật khẩu", "Password changed"));
              close();
            }}
          />
        </Dialog>
      )}
      {dialog === "two-factor" && (
        <Dialog title={t("Bật xác thực hai lớp", "Enable two-factor authentication")} onClose={() => (void reload(), close())}>
          <TwoFactorForm
            onDone={async () => {
              await reload();
              toast(t("Đã bật xác thực hai lớp", "Two-factor authentication enabled"));
              close();
            }}
          />
        </Dialog>
      )}
      {dialog === "no-two-factor" && (
        <Dialog title={t("Tắt xác thực hai lớp", "Disable two-factor authentication")} onClose={close}>
          <Form
            danger
            submit={t("Tắt", "Disable")}
            actions={<Button onClick={close}>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async (values) => {
              await api("POST", "/auth/2fa/disable", values);
              await reload();
              toast(t("Đã tắt xác thực hai lớp", "Two-factor authentication disabled"));
              close();
            }}
          >
            <p>
              {t(
                "Khi tắt, chỉ cần mật khẩu là vào được tài khoản. Vai trò bắt buộc hai lớp sẽ phải bật lại ngay.",
                "When disabled, only a password is required to sign in. Roles requiring 2FA will have to re-enable it immediately.",
              )}
            </p>
            <Field label={t("Mật khẩu hiện tại", "Current password")} name="current_password" type="password" autoComplete="current-password" required autoFocus />
          </Form>
        </Dialog>
      )}
      {dialog === "avatar" && <AvatarCropDialog onClose={close} onSaved={reload} />}
    </div>
  );
}

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Mail, Send } from "lucide-react";
import { api } from "../api/client";
import { useAccounts } from "../api/queries";
import type { AlertSettings, Mailbox, MailSecurity } from "../api/types";
import { useT } from "../lib/i18n";
import { useMe } from "../me";
import { MailLogsView, useMailLogs } from "./MailLogs";
import { toast } from "./toast";
import { ActionButton, Button, Dialog, Empty, Field, Form, Loaded, SelectField, Status } from "./ui";

export function MailSettings() {
  const t = useT();
  const client = useQueryClient();
  const accounts = useAccounts();
  const { user } = useMe();
  const boxes = useQuery({ queryKey: ["mailboxes"], queryFn: () => api<Mailbox[]>("GET", "/mail/boxes") });
  const logs = useMailLogs(true);
  const legacy = useQuery({ queryKey: ["alert-settings"], queryFn: () => api<AlertSettings>("GET", "/settings/alerts") });
  const [section, setSection] = useState<"mailboxes" | "logs">("mailboxes");
  const [editing, setEditing] = useState<Mailbox | "new" | null>(null);
  const admins = accounts.data?.filter((a) => a.active && a.role !== "user") ?? [];
  const admin = (id: string) => admins.find((a) => a.id === id);

  return (
    <Loaded query={boxes}>
      {(rows) => (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 md:grid md:grid-cols-[204px_minmax(0,1fr)]">
          <nav className="subnav self-start max-w-full" aria-label={t("Mục cấu hình email", "Email sections")}>
            <div className="subnav-group">
              <div className="subnav-group__label">{t("Email", "Email")}</div>
              <button
                type="button"
                aria-current={section === "mailboxes" ? "page" : undefined}
                className={`subnav-item ${section === "mailboxes" ? "is-active" : ""}`}
                onClick={() => setSection("mailboxes")}
              >
                <Mail size={15} />
                <span className="min-w-0 flex-1 truncate whitespace-nowrap">{t("Hộp thư gửi", "Mailboxes")}</span>
                <span className="subnav-item__count">{rows.length}</span>
              </button>
              <button
                type="button"
                aria-current={section === "logs" ? "page" : undefined}
                className={`subnav-item ${section === "logs" ? "is-active" : ""}`}
                onClick={() => setSection("logs")}
              >
                <History size={15} />
                <span className="min-w-0 flex-1 truncate whitespace-nowrap">{t("Email đã gửi", "Sent emails")}</span>
                <span className="subnav-item__count">{logs.data?.length ?? 0}</span>
              </button>
            </div>
          </nav>

          {section === "mailboxes" ? (
            <div className="scroll-hover flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
              <div className="cluster">
                <div className="min-w-0 flex-1">
                  <h2>{t("Hộp thư gửi", "Outgoing mailboxes")}</h2>
                  <p className="text-muted">
                    {t(
                      "Mật khẩu tạm gửi từ hộp thư của admin thao tác. Nếu không có, dùng hộp thư mặc định.",
                      "Temporary passwords use the acting admin’s mailbox or the default if unavailable.",
                    )}
                  </p>
                </div>
                <Button variant="primary" onClick={() => setEditing("new")}>
                  {t("Thêm hộp thư", "Add mailbox")}
                </Button>
              </div>
              {!rows.some((b) => b.is_default && admin(b.user_id)) && (
                <p className="notice">
                  {t(
                    "Chọn một hộp thư mặc định để bật OTP email, thông báo và nhắc hạn.",
                    "Select a default mailbox to enable email OTP, notifications and reminders.",
                  )}
                </p>
              )}
              <div className="grid shrink-0 gap-3 lg:grid-cols-2">
                {rows.map((b) => (
                  <section className="profile-card" key={b.id}>
                    <div className="profile-card__head flex-wrap">
                      <Mail size={18} />
                      <div className="min-w-0 flex-1 break-all">
                        <h2>{b.config.email}</h2>
                        <p>{admin(b.user_id)?.name ?? t("Admin không hoạt động", "Inactive admin")}</p>
                      </div>
                      {b.is_default && <span className="tag">{t("Mặc định", "Default")}</span>}
                      <Status tone={b.enabled && admin(b.user_id) ? "ok" : "off"}>
                        {b.enabled && admin(b.user_id) ? t("Bật", "On") : t("Tắt", "Off")}
                      </Status>
                    </div>
                    <div className="profile-card__body flex flex-col gap-3">
                      <p className="mono break-all">
                        {b.config.host}:{b.config.port} · {b.config.security.toUpperCase()}
                      </p>
                      <div className="cluster">
                        <ActionButton
                          title={user.email}
                          action={async () => {
                            try {
                              await api("POST", `/mail/boxes/${b.id}/test`);
                              toast(t(`Đã gửi thư thử tới ${user.email}`, `Sent test to ${user.email}`));
                            } finally {
                              await client.invalidateQueries({ queryKey: ["mail-logs"] });
                            }
                          }}
                        >
                          <Send size={14} />
                          {t("Gửi thử cho tôi", "Send me a test")}
                        </ActionButton>
                        <Button onClick={() => setEditing(b)}>{t("Chỉnh sửa", "Edit")}</Button>
                        <ActionButton
                          variant="danger"
                          ask={t("Xóa cấu hình hộp thư này?", "Delete this mailbox configuration?")}
                          action={async () => {
                            await api("DELETE", `/mail/boxes/${b.id}`);
                            await boxes.refetch();
                          }}
                        >
                          {t("Xóa", "Delete")}
                        </ActionButton>
                      </div>
                    </div>
                  </section>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
              <div>
                <h2>{t("Email đã gửi", "Sent emails")}</h2>
                <p className="text-muted">
                  {t(
                    "Theo dõi toàn bộ thư đã gửi, nơi nhận của từng yêu cầu và lỗi chuyển phát SMTP nếu có.",
                    "Inspect every sent message, request recipients, and SMTP delivery errors.",
                  )}
                </p>
              </div>
              <MailLogsView senderOptions={rows.map((b) => b.config.email)} />
            </div>
          )}

          {editing && (
            <MailboxEditor
              box={editing === "new" ? undefined : editing}
              initial={legacy.data}
              first={!rows.length}
              admins={admins.filter((a) => !rows.some((b) => b.user_id === a.id && (editing === "new" || b.id !== editing.id)))}
              close={() => setEditing(null)}
              saved={async () => {
                await boxes.refetch();
                setEditing(null);
              }}
            />
          )}
        </div>
      )}
    </Loaded>
  );
}

function MailboxEditor({
  box,
  first,
  initial,
  admins,
  close,
  saved,
}: {
  box?: Mailbox;
  first: boolean;
  initial?: AlertSettings;
  admins: { id: string; name: string; email: string }[];
  close: () => void;
  saved: () => Promise<void>;
}) {
  const t = useT();
  const c = box?.config;
  const relay = first && initial?.smtp_host ? initial : undefined;
  const [security, setSecurity] = useState<MailSecurity>(c?.security ?? (relay ? "none" : "starttls"));
  const [port, setPort] = useState(String(c?.port ?? relay?.smtp_port ?? 587));
  const [enabled, setEnabled] = useState(box?.enabled ?? true);
  const [primary, setPrimary] = useState(box?.is_default ?? first);
  return (
    <Dialog title={box ? t("Sửa hộp thư", "Edit mailbox") : t("Thêm hộp thư", "Add mailbox")} onClose={close} wide>
      {!admins.length ? (
        <Empty title={t("Không còn admin chưa có hộp thư", "All active admins have a mailbox")} />
      ) : (
        <Form
          submit={t("Lưu hộp thư", "Save mailbox")}
          actions={<Button onClick={close}>{t("Hủy", "Cancel")}</Button>}
          onSubmit={async (v) => {
            const { user_id, password, ...fields } = v;
            await api("PUT", "/mail/boxes", {
              id: box?.id,
              user_id,
              password,
              enabled,
              is_default: enabled && primary,
              config: { ...fields, username: v.username ?? "", port: Number(port), security },
            });
            await saved();
          }}
        >
          <SelectField name="user_id" label={t("Quản trị viên", "Administrator")} defaultValue={box?.user_id ?? admins[0]?.id} required>
            {admins.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.email}
              </option>
            ))}
          </SelectField>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              name="email"
              label={t("Email gửi đi", "From address")}
              type="email"
              required
              defaultValue={c?.email ?? relay?.smtp_from}
            />
            <Field name="display_name" label={t("Tên hiển thị", "Display name")} defaultValue={c?.display_name ?? "InfraPlot"} />
            <Field name="host" label="SMTP Host" required defaultValue={c?.host ?? relay?.smtp_host} />
            <div className="grid grid-cols-[1fr_88px] gap-2">
              <SelectField
                name="security"
                label={t("Bảo mật", "Security")}
                value={security}
                onChange={(e) => {
                  const s = e.target.value as MailSecurity;
                  setSecurity(s);
                  setPort({ ssl: "465", starttls: "587", none: "25" }[s]);
                }}
              >
                <option value="starttls">STARTTLS</option>
                <option value="ssl">TLS</option>
                <option value="none">{t("Relay nội bộ", "LAN relay")}</option>
              </SelectField>
              <Field
                name="port"
                label={t("Cổng", "Port")}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                type="number"
                min={1}
                max={65535}
                required
              />
            </div>
            {security !== "none" ? (
              <>
                <Field name="username" label={t("Tài khoản SMTP", "SMTP username")} autoComplete="off" defaultValue={c?.username} />
                <Field
                  name="password"
                  type="password"
                  label={t("Mật khẩu SMTP", "SMTP password")}
                  autoComplete="new-password"
                  placeholder={box?.has_password ? t("Để trống để giữ nguyên", "Leave blank to keep") : ""}
                />
              </>
            ) : (
              <p className="notice sm:col-span-2">
                {t(
                  "Relay không mã hóa thư, kể cả mật khẩu tạm và OTP. Chỉ dùng trong mạng nội bộ tin cậy.",
                  "Relay sends unencrypted mail, including passwords and OTPs. Use only on a trusted LAN.",
                )}
              </p>
            )}
          </div>
          <Field
            name="site_url"
            label={t("Địa chỉ InfraPlot trong thư", "InfraPlot URL in messages")}
            type="url"
            defaultValue={c?.site_url ?? window.location.origin}
          />
          <div className="cluster">
            <label>
              <input className="checkbox" type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{" "}
              {t("Bật gửi", "Enable sending")}
            </label>
            <label>
              <input
                className="checkbox"
                type="checkbox"
                disabled={!enabled}
                checked={enabled && primary}
                onChange={(e) => setPrimary(e.target.checked)}
              />{" "}
              {t("Mặc định cho OTP và thông báo", "Default for OTP and notifications")}
            </label>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { AccountRequest, AccountWithPassword } from "../api/types";
import { useRefresh } from "../api/queries";
import { dateTime } from "../lib/format";
import { useT } from "../lib/i18n";
import { ActionButton, Button, Dialog, Empty, Loaded, Panel, Row, Secret, Status } from "./ui";

export function AccountDelivery({ result, close }: { result: AccountWithPassword; close: () => void }) {
  const t = useT();
  const { account, email_sent, one_time_password } = result;
  return (
    <Dialog title={t(`Tài khoản của ${account.name}`, `Account for ${account.name}`)} onClose={close}>
      <Row label={t("Tên đăng nhập", "Username")}>{account.username}</Row>
      <Row label="Email">{account.email}</Row>
      {email_sent ? (
        <p className="notice">
          {t(
            "Đã gửi tên đăng nhập và mật khẩu tạm qua email. Người nhận phải đổi mật khẩu khi đăng nhập.",
            "Sign-in details sent by email. A password change is required at sign-in.",
          )}
        </p>
      ) : (
        <>
          {email_sent === false && (
            <p className="notice notice--error" role="alert">
              {t("Không gửi được email. Hãy bàn giao mật khẩu qua kênh riêng.", "Email failed. Share the password privately.")}
            </p>
          )}
          <p>
            {t(
              "Mật khẩu chỉ hiện một lần. Gửi riêng cho người dùng và yêu cầu đổi ngay khi đăng nhập.",
              "Shown only once. Share privately. The user must change this password at sign-in.",
            )}
          </p>
          <Secret value={one_time_password} />
        </>
      )}
      <Button variant="primary" className="self-start" onClick={close}>
        {t("Đóng", "Close")}
      </Button>
    </Dialog>
  );
}

export function useInbox() {
  return useQuery({ queryKey: ["mail-inbox"], queryFn: () => api<AccountRequest[]>("GET", "/mail/inbox"), refetchInterval: 30000 });
}

export function RequestInbox({ tabs }: { tabs: ReactNode }) {
  const t = useT();
  const inbox = useInbox();
  const refresh = useRefresh();
  const [result, setResult] = useState<AccountWithPassword | null>(null);
  const [history, setHistory] = useState(false);
  const review = async (id: string, approve: boolean) => {
    const issued = await api<AccountWithPassword | null>("POST", `/mail/inbox/${id}`, { approve });
    setResult(issued);
    await refresh();
  };
  return (
    <Panel className="panel--fill">
      <h1>{t("Yêu cầu tài khoản", "Account requests")}</h1>
      {tabs}
      <div className="cluster">
        <Button active={!history} onClick={() => setHistory(false)}>
          {t("Chờ duyệt", "Pending")}
        </Button>
        <Button active={history} onClick={() => setHistory(true)}>
          {t("Đã xử lý", "Resolved")}
        </Button>
        <Button className="ml-auto" onClick={() => void inbox.refetch()}>
          {t("Làm mới", "Refresh")}
        </Button>
      </div>
      <Loaded query={inbox} skeleton="cards">
        {(rows) => {
          const visible = rows.filter((r) => (r.status !== "pending") === history);
          return (
            <div className="scroll-hover flex min-h-0 flex-col gap-3 overflow-auto">
              {!visible.length && <Empty title={t("Không có yêu cầu", "No requests")} />}
              {visible.map(({ id, details: d, status, created_at }) => (
                <div className="shrink-0 rounded-xl border border-border p-4" key={id}>
                  <div className="cluster">
                    <b>{d.kind === "account" ? t("Cấp tài khoản", "Create account") : t("Đặt lại mật khẩu", "Reset password")}</b>
                    <span className="text-muted">{dateTime(created_at)}</span>
                    {history && (
                      <Status tone={status === "approved" ? "ok" : "off"}>
                        {status === "approved" ? t("Đã duyệt", "Approved") : t("Đã từ chối", "Rejected")}
                      </Status>
                    )}
                  </div>
                  <p className="mt-2 break-all">{[d.name, `@${d.username}`, d.email].filter(Boolean).join(" · ")}</p>
                  {d.message && <p className="mt-2 whitespace-pre-wrap break-words text-muted">{d.message}</p>}
                  {!history && (
                    <div className="cluster mt-3">
                      <ActionButton
                        variant="primary"
                        ask={
                          d.kind === "account"
                            ? t(
                                `Đã xác minh yêu cầu? Tạo tài khoản User cho ${d.email}?`,
                                `Verified the request? Create a user for ${d.email}?`,
                              )
                            : t(
                                `Đã xác minh yêu cầu của ${d.username}? Mọi phiên đăng nhập sẽ kết thúc. Thao tác này giữ nguyên 2FA.`,
                                `Verified the request for ${d.username}? All sessions will end. 2FA stays enabled.`,
                              )
                        }
                        action={() => review(id, true)}
                      >
                        {t("Duyệt", "Approve")}
                      </ActionButton>
                      <ActionButton
                        variant="danger"
                        ask={t("Từ chối yêu cầu này?", "Reject this request?")}
                        action={() => review(id, false)}
                      >
                        {t("Từ chối", "Reject")}
                      </ActionButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          );
        }}
      </Loaded>
      {result && <AccountDelivery result={result} close={() => setResult(null)} />}
    </Panel>
  );
}

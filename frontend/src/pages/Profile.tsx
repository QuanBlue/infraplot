import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "../api/client";
import { useRefresh, useTokens } from "../api/queries";
import type { CreatedToken, NewToken, Session } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Button, Dialog, Field, Form, Loaded, Panel, Row, Secret, Status } from "../components/ui";
import { ago, date, dateTime } from "../lib/format";
import { PERMISSIONS, ROLES } from "../lib/labels";
import { switchTheme, usePreference } from "../lib/store";
import { useMe } from "../me";
import { ChangePasswordForm, TwoFactorForm, useReloadMe } from "./SignIn";

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-x-8 gap-y-2 border-t border-border py-5 first:border-t-0 first:pt-0">
      <div className="max-w-[260px]">
        <h2>{title}</h2>
        {note && <p className="text-muted">{note}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

/** "Chrome trên Windows" from the long string browsers send. */
export function device(agent: string) {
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
  return browser && system ? `${browser} trên ${system}` : browser || agent.slice(0, 60) || "Không rõ thiết bị";
}

export function Profile() {
  const { user, can } = useMe();
  const reload = useReloadMe();
  const refresh = useRefresh();
  const [theme] = usePreference("theme");
  const [side, setSide] = usePreference("side");
  const [dialog, setDialog] = useState<"password" | "two-factor" | "no-two-factor" | "token" | null>(null);
  const close = () => setDialog(null);
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => api<Session[]>("GET", "/auth/sessions") });
  const tokens = useTokens();
  const others = sessions.data?.filter((session) => !session.current) ?? [];
  const granted = PERMISSIONS.flatMap(([, items]) => items).filter(([key]) => can(key));

  return (
    <Panel className="!px-6 !py-5">
      <h1>Hồ sơ cá nhân</h1>
      <div className="max-w-[900px]">
        <Section title="Thông tin" note="Nhờ quản trị viên nếu cần sửa tên hoặc email.">
          <div>
            <Row label="Họ tên">{user.name}</Row>
            <Row label="Email">{user.email}</Row>
            <Row label="Vai trò">{ROLES[user.role][0]}</Row>
          </div>
        </Section>
        <Section title="Quyền của bạn" note={ROLES[user.role][1]}>
          {granted.length ? (
            <ul className="flex flex-wrap gap-x-5 gap-y-1">
              {granted.map(([key, name]) => (
                <li key={key} className="list-none">
                  <Status tone="ok">{name}</Status>
                </li>
              ))}
            </ul>
          ) : (
            <p>Bạn xem được những gì được giao cho mình.</p>
          )}
        </Section>
        <Section title="Bảo mật">
          <div className="cluster border-b border-border pb-3">
            <span className="flex-1">Mật khẩu</span>
            <Button onClick={() => setDialog("password")}>Đổi mật khẩu</Button>
          </div>
          <div className="cluster">
            <span className="flex-1">
              Xác thực hai lớp
              <br />
              <Status tone={user.two_factor ? "ok" : "warn"}>{user.two_factor ? "Đã bật" : "Chưa bật"}</Status>
            </span>
            {user.two_factor ? (
              <Button onClick={() => setDialog("no-two-factor")}>Tắt</Button>
            ) : (
              <Button variant="primary" onClick={() => setDialog("two-factor")}>
                Bật ngay
              </Button>
            )}
          </div>
        </Section>
        <Section title="Phiên đăng nhập" note="Thấy thiết bị lạ thì đăng xuất nó và đổi mật khẩu.">
          <Loaded query={sessions}>
            {(data) => (
              <div>
                {data.map((session) => (
                  <div key={session.id} className="cluster border-b border-border py-2">
                    <span className="min-w-0 flex-1">
                      <b>{device(session.user_agent)}</b>
                      <span className="block text-muted">
                        <span className="mono">{session.ip}</span>, {session.current ? "phiên này" : `dùng lần cuối ${ago(session.last_seen_at)}`}
                      </span>
                    </span>
                    {!session.current && (
                      <ActionButton
                        small
                        action={async () => {
                          await api("DELETE", `/auth/sessions/${session.id}`);
                          await sessions.refetch();
                          toast("Đã đăng xuất thiết bị đó");
                        }}
                      >
                        Đăng xuất
                      </ActionButton>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Loaded>
          {others.length > 1 && (
            <ActionButton
              className="self-start"
              ask="Đăng xuất mọi thiết bị khác?"
              action={async () => {
                await Promise.all(others.map((session) => api("DELETE", `/auth/sessions/${session.id}`)));
                await sessions.refetch();
                toast("Đã đăng xuất mọi thiết bị khác");
              }}
            >
              Đăng xuất mọi thiết bị khác
            </ActionButton>
          )}
        </Section>
        <Section title="Hiển thị" note="Lưu riêng trên trình duyệt này.">
          <div className="cluster" role="group" aria-label="Màu nền">
            <span className="w-20">Màu nền</span>
            {(
              [
                ["", "Theo máy"],
                ["light", "Sáng"],
                ["dark", "Tối"],
              ] as const
            ).map(([key, name]) => (
              <Button key={key} active={theme === key} onClick={(event) => switchTheme(key, { x: event.clientX, y: event.clientY })}>
                {name}
              </Button>
            ))}
          </div>
          <div className="cluster" role="group" aria-label="Menu trái">
            <span className="w-20">Menu trái</span>
            <Button active={side !== "1"} onClick={() => setSide("")}>
              Thu gọn
            </Button>
            <Button active={side === "1"} onClick={() => setSide("1")}>
              Mở rộng
            </Button>
          </div>
        </Section>
        <Section title="Mã API" note="Cho script đọc dữ liệu thay bạn. Mã chỉ đọc được, và chỉ thấy những gì bạn thấy.">
          {tokens.data?.map((token) => (
            <div key={token.id} className="cluster border-b border-border pb-2">
              <span className="min-w-0 flex-1">
                <b>{token.name}</b>
                <span className="block text-muted">
                  Hết hạn {date(token.expires_at)}
                  {token.last_used_at ? `, dùng lần cuối ${dateTime(token.last_used_at)}` : ", chưa dùng"}
                  {token.allowed_ips.length > 0 && `, chỉ từ ${token.allowed_ips.join(", ")}`}
                </span>
              </span>
              <ActionButton
                small
                variant="danger"
                ask="Thu hồi mã này? Script đang dùng nó sẽ dừng ngay."
                action={async () => {
                  await api("DELETE", `/tokens/${token.id}`);
                  await refresh();
                  toast("Đã thu hồi mã");
                }}
              >
                Thu hồi
              </ActionButton>
            </div>
          ))}
          <Button className="self-start" onClick={() => setDialog("token")}>
            Tạo mã API
          </Button>
        </Section>
      </div>

      {dialog === "password" && (
        <Dialog title="Đổi mật khẩu" onClose={close}>
          <p className="text-muted">Các thiết bị khác sẽ bị đăng xuất.</p>
          <ChangePasswordForm
            actions={<Button onClick={close}>Hủy</Button>}
            onDone={async () => {
              await Promise.all([reload(), sessions.refetch()]);
              toast("Đã đổi mật khẩu");
              close();
            }}
          />
        </Dialog>
      )}
      {dialog === "two-factor" && (
        <Dialog title="Bật xác thực hai lớp" onClose={() => (void reload(), close())}>
          <TwoFactorForm
            onDone={async () => {
              await reload();
              toast("Đã bật xác thực hai lớp");
              close();
            }}
          />
        </Dialog>
      )}
      {dialog === "no-two-factor" && (
        <Dialog title="Tắt xác thực hai lớp" onClose={close}>
          <Form
            danger
            submit="Tắt"
            actions={<Button onClick={close}>Hủy</Button>}
            onSubmit={async (values) => {
              await api("POST", "/auth/2fa/disable", values);
              await reload();
              toast("Đã tắt xác thực hai lớp");
              close();
            }}
          >
            <p>Khi tắt, chỉ cần mật khẩu là vào được tài khoản. Vai trò bắt buộc hai lớp sẽ phải bật lại ngay.</p>
            <Field label="Mật khẩu hiện tại" name="current_password" type="password" autoComplete="current-password" required autoFocus />
          </Form>
        </Dialog>
      )}
      {dialog === "token" && <TokenDialog onClose={close} />}
    </Panel>
  );
}

function TokenDialog({ onClose }: { onClose: () => void }) {
  const refresh = useRefresh();
  const [token, setToken] = useState("");
  return (
    <Dialog title="Tạo mã API" onClose={onClose}>
      {token ? (
        <>
          <p>
            Chép mã này ngay, <b>nó không hiện lại lần nữa</b>.
          </p>
          <Secret value={token} />
          <p className="text-muted">
            Gửi kèm mỗi yêu cầu trong header <span className="mono">Authorization: Bearer …</span>
          </p>
          <Button variant="primary" className="self-start" onClick={onClose}>
            Xong
          </Button>
        </>
      ) : (
        <Form
          submit="Tạo mã"
          actions={<Button onClick={onClose}>Hủy</Button>}
          onSubmit={async ({ name = "", days, allowed_ips = "", current_password = "" }) => {
            const body: NewToken = { name, days: Number(days), allowed_ips: allowed_ips.split(/[\s,]+/).filter(Boolean), current_password };
            const created = await api<CreatedToken>("POST", "/tokens", body);
            await refresh();
            setToken(created.token);
          }}
        >
          <Field label="Tên" name="name" placeholder="vd: Script giám sát" required autoFocus maxLength={100} />
          <Field label="Số ngày dùng được" name="days" type="number" min={1} max={365} defaultValue={90} required />
          <Field label="Chỉ cho phép từ IP" name="allowed_ips" className="mono" placeholder="10.0.0.5, 10.0.1.0/24" hint="Để trống thì dùng được từ mọi nơi." />
          <Field label="Mật khẩu hiện tại" name="current_password" type="password" autoComplete="current-password" required />
        </Form>
      )}
    </Dialog>
  );
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "../api/client";
import type { Me, NextStep, RecoveryCodes, TwoFactorSetup } from "../api/types";
import { Logo } from "../components/Icon";
import { signOut } from "../components/Shell";
import {
  ActionButton,
  Dialog,
  TextField,
  UsernameField,
  Button,
  Field,
  Form,
  LangSwitch,
  Loading,
  OtpField,
  Secret,
  useField,
} from "../components/ui";
import { useT } from "../lib/i18n";

function Card({ title, note, children, wide }: { title: string; note?: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="app auth">
      <main className={`panel flex w-full flex-col gap-5 p-8 ${wide ? "max-w-[560px]" : "max-w-[432px]"}`}>
        <div className="flex items-center justify-between gap-2">
          <Link to="/" className="flex items-center gap-2.5 font-semibold">
            <Logo size={24} />
            InfraPlot
          </Link>
          <LangSwitch />
        </div>
        <div>
          <h1 className="!text-2xl !leading-8">{title}</h1>
          {note && <p className="text-muted">{note}</p>}
        </div>
        {children}
      </main>
    </div>
  );
}

export const useReloadMe = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["me"] });
};

export function Login() {
  const [request, setRequest] = useState<"account" | "password_reset" | null>(null);
  const [sent, setSent] = useState(false);
  const t = useT();
  const client = useQueryClient();
  return (
    <Card
      title={t("Đăng nhập", "Sign in")}
      note={t("Dùng tên đăng nhập hoặc email và mật khẩu được cấp.", "Use your username or email and your password.")}
    >
      <Form
        submit={t("Tiếp tục", "Continue")}
        onSubmit={async (values) => client.setQueryData(["me"], await api<Me>("POST", "/auth/login", values))}
      >
        <Field
          label={t("Tên đăng nhập hoặc email", "Username or email")}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          autoFocus
        />
        <Field label={t("Mật khẩu", "Password")} name="password" type="password" autoComplete="current-password" required />
      </Form>
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className="link" onClick={() => setRequest("password_reset")}>
          {t("Quên mật khẩu?", "Forgot password?")}
        </button>
        <button type="button" className="link" onClick={() => setRequest("account")}>
          {t("Yêu cầu tài khoản", "Request an account")}
        </button>
      </div>
      {sent && (
        <p role="status" className="notice">
          {t("Đã gửi yêu cầu tới quản trị viên để xét duyệt.", "Request sent for administrator review.")}
        </p>
      )}
      {request && (
        <Dialog
          title={
            request === "account"
              ? t("Yêu cầu cấp tài khoản", "Request an account")
              : t("Yêu cầu đặt lại mật khẩu", "Request a password reset")
          }
          onClose={() => setRequest(null)}
        >
          <Form
            submit={t("Gửi yêu cầu", "Submit request")}
            onSubmit={async (values) => {
              await api("POST", "/auth/requests", { name: "", ...values, kind: request });
              setRequest(null);
              setSent(true);
            }}
          >
            {request === "account" && <Field name="name" label={t("Họ tên", "Full name")} required maxLength={100} />}
            <UsernameField />
            <Field name="email" label="Email" type="email" required maxLength={254} />
            <TextField
              name="message"
              rows={3}
              maxLength={1000}
              label={t("Ghi chú cho quản trị viên", "Message for administrators")}
              hint={t("Không gửi mật khẩu hoặc mã OTP.", "Do not include passwords or OTPs.")}
            />
          </Form>
        </Dialog>
      )}
    </Card>
  );
}

export function ChangePasswordForm({ onDone, actions }: { onDone: (newPassword?: string) => unknown; actions?: ReactNode }) {
  const t = useT();
  return (
    <Form
      submit={t("Đổi mật khẩu", "Change password")}
      actions={actions}
      onSubmit={async (values) => {
        if (values.new_password !== values.confirm_password) {
          throw new ApiError(422, {
            code: "invalid",
            message: t("Mật khẩu nhập lại không khớp.", "Passwords do not match."),
            field: "confirm_password",
          });
        }
        await api("POST", "/auth/password", {
          current_password: values.current_password,
          new_password: values.new_password,
        });
        await onDone(values.new_password);
      }}
    >
      <Field
        label={t("Mật khẩu hiện tại", "Current password")}
        name="current_password"
        type="password"
        autoComplete="current-password"
        required
      />
      <Field
        label={t("Mật khẩu mới", "New password")}
        name="new_password"
        type="password"
        autoComplete="new-password"
        hint={t("Ít nhất 12 ký tự, có chữ hoa, chữ thường và chữ số.", "At least 12 characters with uppercase, lowercase, and a number.")}
        required
      />
      <Field
        label={t("Nhập lại mật khẩu mới", "Confirm new password")}
        name="confirm_password"
        type="password"
        autoComplete="new-password"
        required
      />
    </Form>
  );
}

function CodeField({ backup }: { backup?: boolean }) {
  const t = useT();
  const field = useField("code");
  if (!backup) {
    return <OtpField key="otp" label={t("Mã 6 số trong ứng dụng xác thực", "6-digit code from authenticator app")} />;
  }
  return (
    <div className="form-field">
      <label htmlFor={field.id}>{t("Mã khôi phục", "Recovery code")}</label>
      <input
        key="backup"
        {...field.props}
        className="input otp-input otp-input--text"
        inputMode="text"
        autoComplete="one-time-code"
        maxLength={40}
        required
        autoFocus
      />
      {field.note}
    </div>
  );
}

export function TwoFactorForm({
  onDone,
  initialPassword,
  onConsumeInitialPassword,
}: {
  onDone: () => unknown;
  initialPassword?: string | null;
  onConsumeInitialPassword?: () => void;
}) {
  const t = useT();
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [autoLoading, setAutoLoading] = useState(!!initialPassword);
  const mounted = useRef(true);
  const started = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!initialPassword || setup || started.current) return;
    started.current = true;
    const password = initialPassword;
    onConsumeInitialPassword?.();
    void api<TwoFactorSetup>("POST", "/auth/2fa/setup", { current_password: password })
      .then((res) => {
        if (mounted.current) setSetup(res);
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted.current) setAutoLoading(false);
      });
  }, [initialPassword, onConsumeInitialPassword, setup]);

  if (codes) {
    return (
      <div className="swap flex flex-col gap-4">
        <p>
          {t(
            <>
              Lưu các mã khôi phục này ở nơi an toàn. Mỗi mã dùng được một lần khi bạn mất điện thoại, và <b>chúng sẽ không hiện lại</b>.
            </>,
            <>
              Save these recovery codes in a safe place. Each code works once if you lose your phone, and{" "}
              <b>they will not be shown again</b>.
            </>,
          )}
        </p>
        <Secret value={codes.join("\n")} />
        <Button variant="primary" onClick={onDone}>
          {t("Tôi đã lưu các mã", "I've saved these codes")}
        </Button>
      </div>
    );
  }
  if (!setup) {
    if (autoLoading) return <Loading />;
    return (
      <Form
        submit={t("Tiếp tục", "Continue")}
        onSubmit={async (values) => setSetup(await api<TwoFactorSetup>("POST", "/auth/2fa/setup", values))}
      >
        <Field
          key="password"
          label={t("Nhập lại mật khẩu", "Re-enter password")}
          name="current_password"
          type="password"
          autoComplete="current-password"
          required
        />
      </Form>
    );
  }
  return (
    <div className="swap flex flex-col gap-4">
      <p>
        {t(
          "Quét mã bằng ứng dụng xác thực như Google Authenticator hoặc Aegis, rồi nhập mã 6 số.",
          "Scan the QR code with an authenticator app such as Google Authenticator or Aegis, then enter the 6-digit code.",
        )}
      </p>
      <div className="flex flex-wrap items-start gap-6">
        <img
          alt={t("Mã QR để thêm InfraPlot vào ứng dụng xác thực", "QR code to add InfraPlot to your authenticator app")}
          className="size-46 rounded-[3px] border border-border bg-white"
          src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qr_svg)}`}
        />
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer text-muted">{t("Không quét được?", "Can't scan?")}</summary>
          <p className="py-2">{t("Nhập khóa này vào ứng dụng:", "Enter this key in your app:")}</p>
          <Secret value={setup.secret} />
        </details>
      </div>
      <Form
        submit={t("Bật xác thực hai lớp", "Enable two-factor authentication")}
        onSubmit={async (values) => setCodes((await api<RecoveryCodes>("POST", "/auth/2fa/enable", values)).codes)}
      >
        <CodeField />
      </Form>
    </div>
  );
}

export function PendingStep({ step }: { step: NextStep }) {
  const t = useT();
  const reload = useReloadMe();
  const [backup, setBackup] = useState(false);
  const [email, setEmail] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const available = useQuery({
    queryKey: ["login-email-otp"],
    queryFn: () => api<boolean>("GET", "/auth/2fa/email"),
    enabled: step === "enter_code",
    retry: false,
    gcTime: 0,
  });
  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);
  const [recentPassword, setRecentPassword] = useState<string | null>(null);
  const leave = (
    <button type="button" className="link self-start" onClick={signOut}>
      {t("Đăng nhập bằng tài khoản khác", "Sign in with another account")}
    </button>
  );
  switch (step) {
    case "enter_code":
      return (
        <Card title={t("Xác thực hai lớp", "Two-factor authentication")} note={t("Bước 2 trong 2.", "Step 2 of 2.")}>
          <Form
            key={email ? "email" : backup ? "backup" : "app"}
            submit={t("Đăng nhập", "Sign in")}
            onSubmit={async (values) => {
              await api("POST", "/auth/2fa/verify", { ...values, email });
              await reload();
            }}
          >
            {email ? (
              <OtpField label={t("Mã 6 số gửi qua email · hiệu lực 5 phút", "6-digit email code · valid for 5 minutes")} />
            ) : (
              <CodeField backup={backup} />
            )}
          </Form>
          {available.data && (
            <ActionButton
              disabled={seconds > 0 && email}
              action={async () => {
                if (!seconds) {
                  await api("POST", "/auth/2fa/email");
                  setSeconds(60);
                }
                setBackup(false);
                setEmail(true);
              }}
            >
              {email
                ? t("Gửi lại mã", "Resend code") + (seconds ? ` (${seconds}s)` : "")
                : seconds
                  ? t("Nhập mã đã gửi qua email", "Enter emailed code")
                  : t("Nhận mã qua email", "Send code by email")}
            </ActionButton>
          )}
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-2">
            <button
              type="button"
              className="link"
              onClick={() => {
                setEmail(false);
                setBackup(!email && !backup);
              }}
            >
              {backup || email ? t("Dùng mã trong ứng dụng", "Use authenticator code") : t("Dùng mã khôi phục", "Use recovery code")}
            </button>
            {leave}
          </div>
          <p className="text-muted">
            {t(
              "Mất cả điện thoại và mã khôi phục? Nhờ quản trị viên đặt lại xác thực hai lớp.",
              "Lost both your phone and recovery codes? Ask an administrator to reset 2FA.",
            )}
          </p>
        </Card>
      );
    case "change_password":
      return (
        <Card
          title={t("Đặt mật khẩu mới", "Set a new password")}
          note={t("Mật khẩu dùng một lần cần được thay trước khi tiếp tục.", "Your one-time password must be changed before continuing.")}
        >
          <ChangePasswordForm
            onDone={async (newPassword) => {
              if (newPassword) setRecentPassword(newPassword);
              await reload();
            }}
          />
          {leave}
        </Card>
      );
    case "setup_two_factor":
      return (
        <Card
          title={t("Bật xác thực hai lớp", "Enable two-factor authentication")}
          note={t("Tài khoản của bạn bắt buộc dùng xác thực hai lớp.", "Two-factor authentication is required for your account.")}
          wide
        >
          <TwoFactorForm onDone={reload} initialPassword={recentPassword} onConsumeInitialPassword={() => setRecentPassword(null)} />
          {leave}
        </Card>
      );
  }
}

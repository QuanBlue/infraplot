import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Megaphone,
  Network,
  Send,
  ShieldCheck,
  Smartphone,
  User as UserIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, api } from "../api/client";
import type { Me, NextStep, RecoveryCodes, TwoFactorSetup } from "../api/types";
import { Dropdown } from "../components/Dropdown";
import { Icon, Logo } from "../components/Icon";
import { signOut } from "../components/Shell";
import {
  Button,
  ErrorMessage,
  Field,
  Form,
  LangSwitch,
  Loading,
  Secret,
  useField,
} from "../components/ui";
import { getAppearance, subscribeAppearance } from "../lib/appearance";
import { useT } from "../lib/i18n";
import { switchTheme } from "../lib/store";

function NoticeText({ text }: { text: string }) {
  const parts = text.split(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={`mailto:${part}`} className="auth-notice-link">
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function AuthShowcase() {
  const t = useT();
  const appearance = useSyncExternalStore(subscribeAppearance, getAppearance);
  const tagline =
    appearance.login_tagline.trim() || t("Không gian quản trị hạ tầng tập trung", "Centralized infrastructure workspace");
  const headline =
    appearance.login_headline.trim() || t("Vẽ rõ hạ tầng. Nắm chắc từng server.", "Map your infrastructure. Know every server.");
  const subheading =
    appearance.login_subheading.trim() ||
    t(
      "Một không gian duy nhất cho dự án, server, sơ đồ mạng, Cloud VPC, lỗ hổng ATTT, IP & thiết bị văn phòng — an toàn với mã hóa lớp ứng dụng.",
      "One clean workspace for projects, servers, topology maps, Cloud VPCs, vulnerabilities, office IPAM and IT assets — protected by application-layer encryption.",
    );
  const footer =
    appearance.login_footer.trim() ||
    t(
      "Dành cho các đội ngũ vận hành đề cao sự rõ ràng và bảo mật.",
      "Made for focused ops teams that value clarity and security.",
    );
  const features = [
    {
      icon: Network,
      title: t("Sơ đồ & Server", "Maps & Servers"),
      desc: t(
        "Quản lý server, Cloud VPC, tên miền/SSL và tự sinh sơ đồ hạ tầng theo dự án.",
        "Track servers, Cloud VPCs, domains/SSL and auto-generate project topology maps.",
      ),
    },
    {
      icon: ShieldCheck,
      title: t("Phân quyền chi tiết", "Scoped RBAC"),
      desc: t(
        "Tách biệt Admin Dự án, Admin Văn phòng IT, Owner và BO hạ tầng / ứng dụng.",
        "Separate Project Admin, Office IT Admin, project Owners, and Infra/App BOs.",
      ),
    },
    {
      icon: Lock,
      title: t("Mã hóa & 2FA", "Encrypted & 2FA"),
      desc: t(
        "Mã hóa AES-256-GCM toàn bộ dữ liệu DB, xác thực 2 lớp TOTP/Email và nhật ký chỉ đọc.",
        "AES-256-GCM at-rest DB encryption, TOTP/Email 2FA and append-only audit logs.",
      ),
    },
  ];

  return (
    <section className="auth-showcase" aria-hidden="false">
      <svg viewBox="0 0 400 400" fill="none" aria-hidden="true" className="auth-showcase__motif">
        <path d="M90 150 200 95 310 150 200 205Z" stroke="currentColor" strokeOpacity="0.16" strokeWidth="2" />
        <path d="M90 205 200 260 310 205" stroke="currentColor" strokeOpacity="0.11" strokeWidth="2" />
        <path d="M90 260 200 315 310 260" stroke="currentColor" strokeOpacity="0.07" strokeWidth="2" />
      </svg>

      <div className="auth-showcase__inner">
        <div className="auth-showcase__brand">
          <span className="auth-showcase__logo-box">
            <Logo size={20} />
          </span>
          <span className="auth-showcase__wordmark">
            <strong>InfraPlot</strong>
          </span>
        </div>

        <div>
          <p className="auth-showcase__tagline">{tagline}</p>
          <h2 className="auth-showcase__headline">{headline}</h2>
          <p className="auth-showcase__sub">{subheading}</p>
        </div>

        {appearance.login_image_version > 0 ? (
          <div className="auth-showcase__photo">
            <img
              src={`/api/v1/settings/login-image?v=${appearance.login_image_version}`}
              alt="InfraPlot"
            />
          </div>
        ) : (
          <div className="auth-preview" aria-hidden="true">
            <div className="auth-preview__bar">
              <span className="auth-preview__dots">
                <i />
                <i />
                <i />
              </span>
              <span className="auth-preview__title mono">infraplot · production-topology</span>
              <span className="auth-preview__pill">AES-256-GCM</span>
            </div>
            <div className="auth-preview__body">
              <div className="auth-preview__node auth-preview__node--edge">
                <span className="auth-preview__dot auth-preview__dot--ok" />
                <div>
                  <strong>edge-lb-01</strong>
                  <span className="mono">10.20.0.10 · HTTPS 443</span>
                </div>
                <span className="auth-preview__tag">VPC-Prod</span>
              </div>
              <div className="auth-preview__links">
                <span />
                <span />
              </div>
              <div className="auth-preview__row">
                <div className="auth-preview__node">
                  <span className="auth-preview__dot auth-preview__dot--ok" />
                  <div>
                    <strong>api-core-01</strong>
                    <span className="mono">10.20.10.21 · 8 vCPU</span>
                  </div>
                </div>
                <div className="auth-preview__node">
                  <span className="auth-preview__dot auth-preview__dot--ok" />
                  <div>
                    <strong>pg-primary-01</strong>
                    <span className="mono">10.20.30.11 · 32 GB</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        <div>
          <ul className="auth-showcase__features">
            {features.map(({ icon: FeatureIcon, title, desc }) => (
              <li key={title}>
                <div className="auth-showcase__feat-head">
                  <span className="auth-showcase__feat-icon">
                    <FeatureIcon size={14} aria-hidden="true" />
                  </span>
                  <p>{title}</p>
                </div>
                <p className="auth-showcase__feat-desc">{desc}</p>
              </li>
            ))}
          </ul>
          <p className="auth-showcase__foot">{footer}</p>
        </div>
      </div>
    </section>
  );
}

function Card({ title, note, children, wide }: { title: string; note?: string; children: ReactNode; wide?: boolean }) {
  const t = useT();
  const appearance = useSyncExternalStore(subscribeAppearance, getAppearance);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("theme-dark"));
  const toggleTheme = (event: React.MouseEvent) => {
    const next = !document.documentElement.classList.contains("theme-dark");
    switchTheme(next ? "dark" : "light", { x: event.clientX, y: event.clientY });
    setDark(next);
  };

  return (
    <main className="auth-split">
      <AuthShowcase />

      <section className="auth-stage">
        <div className="auth-stage__dots" aria-hidden="true" />
        <div className="auth-stage__glow auth-stage__glow--top" aria-hidden="true" />
        <div className="auth-stage__glow auth-stage__glow--bot" aria-hidden="true" />
        <svg viewBox="0 0 400 400" fill="none" aria-hidden="true" className="auth-stage__motif">
          <path d="M90 150 200 95 310 150 200 205Z" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 4" />
          <path d="M90 205 200 260 310 205" stroke="currentColor" strokeWidth="1.5" />
          <path d="M90 260 200 315 310 260" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 4" />
        </svg>

        <div className="auth-stage__tools">
          <LangSwitch />
          <button
            type="button"
            className="auth-theme-btn"
            aria-label={dark ? t("Chế độ sáng", "Light mode") : t("Chế độ tối", "Dark mode")}
            onClick={toggleTheme}
          >
            <Icon name={dark ? "sun" : "moon"} size={15} />
          </button>
        </div>

        <div className="auth-stage__center">
          <div className={`auth-card-wrap ${wide ? "auth-card-wrap--wide" : ""}`}>
            <div className="auth auth-card">
              <div className="auth-card__brand">
                <div className="flex items-center gap-2.5">
                  <span className="auth-card__logo-box">
                    <Logo size={20} />
                  </span>
                  <div>
                    <span className="auth-card__wordmark">InfraPlot</span>
                    <span className="auth-card__eyebrow">{t("Không gian hạ tầng", "Infrastructure Workspace")}</span>
                  </div>
                </div>
                <span className="auth-secure-pill">
                  <i />
                  {t("Truy cập bảo mật", "Secure Access")}
                </span>
              </div>
              <div className="auth-card__body">
                <div className="flex flex-col gap-1">
                  <h1 className="!text-[22px] !leading-7 !font-bold !tracking-[-0.02em]">{title}</h1>
                  {note && <p className="text-muted text-[13px] leading-5">{note}</p>}
                </div>
                {children}
                {appearance.login_notice.trim() && (
                  <div className="auth-notice-box">
                    <Megaphone size={15} className="auth-notice-box__icon" aria-hidden="true" />
                    <div className="auth-notice-box__body">
                      <NoticeText text={appearance.login_notice.trim()} />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <footer className="auth-stage__foot">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>InfraPlot · {t("Không gian quản trị hạ tầng", "Infrastructure Workspace")}</span>
        </footer>
      </section>
    </main>
  );
}

export const useReloadMe = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["me"] });
};

/** 6-digit segmented OTP input matching WikiHub's 3-3 split boxes. */
function SegmentedOtp({
  value,
  onChange,
  disabled,
  label,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  label: string;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? "");

  const setDigit = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, "");
    if (!cleaned) {
      const next = digits.map((d, i) => (i === index ? "" : d)).join("");
      onChange(next);
      return;
    }
    if (cleaned.length > 1) {
      const next = (value.slice(0, index) + cleaned).replace(/\D/g, "").slice(0, 6);
      onChange(next);
      refs.current[Math.min(next.length, 5)]?.focus();
      return;
    }
    const arr = [...digits];
    arr[index] = cleaned;
    onChange(arr.join("").slice(0, 6));
    if (index < 5) refs.current[index + 1]?.focus();
  };

  return (
    <div className="auth-otp-group" role="group" aria-label={label}>
      {digits.map((digit, index) => (
        <div key={index} className="contents">
          {index === 3 && <span className="auth-otp-sep" aria-hidden="true">-</span>}
          <input
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="text"
            inputMode="numeric"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            maxLength={6}
            value={digit}
            placeholder="·"
            disabled={disabled}
            aria-label={`${label} ${index + 1}`}
            autoFocus={index === 0}
            className="auth-otp-box"
            onChange={(e) => setDigit(index, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Backspace" && !digits[index] && index > 0) {
                refs.current[index - 1]?.focus();
              } else if (e.key === "ArrowLeft" && index > 0) {
                refs.current[index - 1]?.focus();
              } else if (e.key === "ArrowRight" && index < 5) {
                refs.current[index + 1]?.focus();
              }
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
              if (pasted) {
                e.preventDefault();
                onChange(pasted);
                refs.current[Math.min(pasted.length, 5)]?.focus();
              }
            }}
          />
        </div>
      ))}
    </div>
  );
}

export function Login() {
  const [view, setView] = useState<"login" | "contact">("login");
  const [reqKind, setReqKind] = useState<"account" | "password_reset">("account");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [reqName, setReqName] = useState("");
  const [reqUsername, setReqUsername] = useState("");
  const [reqEmail, setReqEmail] = useState("");
  const [reqMessage, setReqMessage] = useState("");
  const [sent, setSent] = useState(false);

  const t = useT();
  const client = useQueryClient();

  if (view === "contact") {
    return (
      <Card
        title={t("Liên hệ quản trị viên", "Contact an administrator")}
        note={t(
          "Không đăng nhập được, cần tài khoản mới hoặc quên mật khẩu? Gửi yêu cầu tới quản trị viên.",
          "Can't sign in, need an account or forgot your password? Send a note to the administrators.",
        )}
      >
        <form
          className="flex flex-col gap-2.5"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            setSubmitting(true);
            try {
              await api("POST", "/auth/requests", {
                kind: reqKind,
                name: reqKind === "account" ? reqName : "",
                username: reqUsername,
                email: reqEmail,
                message: reqMessage,
              });
              setSent(true);
              setView("login");
              setReqName("");
              setReqUsername("");
              setReqEmail("");
              setReqMessage("");
            } catch (err) {
              setError(err);
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <ErrorMessage error={error} />
          <div className="form-field">
            <label htmlFor="req-kind">{t("Bạn cần hỗ trợ gì?", "What do you need?")}</label>
            <Dropdown
              id="req-kind"
              name="kind"
              value={reqKind}
              onChange={(val) => setReqKind(val as "account" | "password_reset")}
              options={[
                { value: "account", label: t("Tạo tài khoản mới cho tôi", "Create an account for me") },
                { value: "password_reset", label: t("Đặt lại mật khẩu", "Reset my password") },
              ]}
            />
          </div>
          {reqKind === "account" && (
            <div className="form-field">
              <label htmlFor="req-name">
                {t("Họ tên", "Your name")} <span className="text-error">*</span>
              </label>
              <input
                id="req-name"
                name="name"
                className="input"
                value={reqName}
                onChange={(e) => setReqName(e.target.value)}
                required
                maxLength={100}
                autoFocus
              />
            </div>
          )}
          <div className="form-field">
            <label htmlFor="req-username">
              {t("Tên đăng nhập", "Username")} <span className="text-error">*</span>
            </label>
            <input
              id="req-username"
              name="username"
              className="input"
              value={reqUsername}
              onChange={(e) => setReqUsername(e.target.value)}
              autoCapitalize="none"
              spellCheck={false}
              required
              maxLength={64}
              autoFocus={reqKind === "password_reset"}
            />
          </div>
          <div className="form-field">
            <label htmlFor="req-email">
              {t("Email của bạn", "Your email")} <span className="text-error">*</span>
            </label>
            <input
              id="req-email"
              name="email"
              type="email"
              className="input"
              value={reqEmail}
              onChange={(e) => setReqEmail(e.target.value)}
              required
              maxLength={254}
            />
            <span className="text-muted text-[12px]">
              {t("Quản trị viên sẽ phản hồi qua địa chỉ này.", "Administrators reply to this address.")}
            </span>
          </div>
          <div className="form-field">
            <label htmlFor="req-msg">
              {t("Lời nhắn", "Message")} <span className="font-normal text-muted">{t("(tùy chọn)", "(optional)")}</span>
            </label>
            <textarea
              id="req-msg"
              name="message"
              rows={2}
              className="input !h-auto resize-none overflow-hidden py-2"
              value={reqMessage}
              onChange={(e) => setReqMessage(e.target.value)}
              maxLength={1000}
              placeholder={t("Thông tin bổ sung cho quản trị viên (không gửi mật khẩu).", "Anything the administrators should know (optional).")}
            />
          </div>
          <button type="submit" className="auth-submit-btn" disabled={submitting}>
            <Send size={15} />
            {submitting ? t("Đang gửi…", "Sending…") : t("Gửi yêu cầu", "Send request")}
          </button>
        </form>
        <button
          type="button"
          className="auth-back-link"
          onClick={() => {
            setError(null);
            setView("login");
          }}
        >
          <ArrowLeft size={14} />
          {t("Quay lại đăng nhập", "Back to sign in")}
        </button>
      </Card>
    );
  }

  return (
    <Card
      title={t("Chào mừng trở lại", "Welcome back")}
      note={t("Đăng nhập để tiếp tục vào InfraPlot.", "Sign in to continue to InfraPlot.")}
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          setSubmitting(true);
          try {
            const me = await api<Me>("POST", "/auth/login", { username, password });
            client.setQueryData(["me"], me);
          } catch (err) {
            setError(err);
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <ErrorMessage error={error} />
        <div className="form-field">
          <label htmlFor="login-username">{t("Tên đăng nhập hoặc email", "Username or e-mail")}</label>
          <div className="auth-input-wrap">
            <UserIcon size={15} className="auth-input-icon" aria-hidden="true" />
            <input
              id="login-username"
              name="username"
              className="input auth-input--with-icon"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={t("username", "username")}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              required
              autoFocus
            />
          </div>
        </div>
        <div className="form-field">
          <label htmlFor="login-password">{t("Mật khẩu", "Password")}</label>
          <div className="auth-input-wrap">
            <Lock size={15} className="auth-input-icon" aria-hidden="true" />
            <input
              id="login-password"
              name="password"
              type={showPw ? "text" : "password"}
              className="input auth-input--with-icon auth-input--with-eye"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              required
            />
            <button
              type="button"
              className="auth-eye-btn"
              aria-label={showPw ? t("Ẩn mật khẩu", "Hide password") : t("Hiện mật khẩu", "Show password")}
              onClick={() => setShowPw(!showPw)}
            >
              {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
        <button type="submit" className="auth-submit-btn mt-1" disabled={submitting || !username.trim() || !password}>
          {submitting ? t("Đang đăng nhập…", "Signing in…") : t("Đăng nhập", "Sign in")}
          <ArrowRight size={15} />
        </button>
      </form>

      <p className="auth-help-line">
        {t("Gặp sự cố đăng nhập?", "Trouble signing in?")}{" "}
        <button
          type="button"
          className="auth-inline-link"
          onClick={() => {
            setError(null);
            setReqKind("password_reset");
            setView("contact");
          }}
        >
          {t("Liên hệ quản trị viên", "Contact an administrator")}
        </button>
      </p>

      {sent && (
        <p role="status" className="notice">
          {t("Đã gửi yêu cầu tới quản trị viên để xét duyệt.", "Request sent for administrator review.")}
        </p>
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
    return (
      <div className="form-field">
        <label htmlFor={field.id}>{t("Mã 6 số trong ứng dụng xác thực", "6-digit code from authenticator app")}</label>
        <input
          key="otp"
          {...field.props}
          className="input otp-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          required
          autoFocus
        />
        {field.note}
      </div>
    );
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
  const [mode, setMode] = useState<"app" | "email" | "recovery">("app");
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [verifyError, setVerifyError] = useState<unknown>(null);
  const [seconds, setSeconds] = useState(0);
  const lastAutoSubmitted = useRef<string | null>(null);
  const verifyingRef = useRef(false);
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

  const verifyCode = async (submittedCode: string, isEmail: boolean) => {
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    setVerifyError(null);
    setVerifying(true);
    try {
      await api("POST", "/auth/2fa/verify", { code: submittedCode, email: isEmail });
      await reload();
    } catch (err) {
      setVerifyError(err);
    } finally {
      verifyingRef.current = false;
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (step !== "enter_code" || mode === "recovery") return;
    if (code.length < 6) {
      lastAutoSubmitted.current = null;
      return;
    }
    const key = `${mode}:${code}`;
    if (code.length === 6 && !verifyingRef.current && lastAutoSubmitted.current !== key) {
      lastAutoSubmitted.current = key;
      void verifyCode(code, mode === "email");
    }
  }, [step, mode, code]);

  const triggerEmailOtp = async () => {
    setMode("email");
    setCode("");
    setVerifyError(null);
    lastAutoSubmitted.current = null;
    if (seconds > 0) return;
    setSendingEmail(true);
    try {
      await api("POST", "/auth/2fa/email");
      setSeconds(60);
    } catch (err) {
      setVerifyError(err);
    } finally {
      setSendingEmail(false);
    }
  };

  const leave = (
    <button type="button" className="auth-back-link" onClick={signOut}>
      <ArrowLeft size={14} />
      {t("Quay lại đăng nhập", "Back to sign in")}
    </button>
  );

  switch (step) {
    case "enter_code":
      return (
        <Card
          title={t("Chào mừng trở lại", "Welcome back")}
          note={t("Đăng nhập để tiếp tục vào InfraPlot.", "Sign in to continue to InfraPlot.")}
        >
          <div className="auth-mode-box">
            {mode === "app" && (
              <>
                <div className="auth-mode-box__title">
                  <ShieldCheck size={15} />
                  <span>{t("Xác thực hai lớp", "Two-factor authentication")}</span>
                </div>
                <p>
                  {t(
                    "Nhập mã 6 số từ ứng dụng xác thực để hoàn tất đăng nhập.",
                    "Enter the 6-digit code from your authenticator app to finish signing in.",
                  )}
                </p>
              </>
            )}
            {mode === "email" && (
              <>
                <div className="auth-mode-box__title">
                  <Mail size={15} />
                  <span>{t("Xác thực qua email", "Email verification")}</span>
                </div>
                <p>
                  {sendingEmail
                    ? t("Đang gửi mã xác thực 6 số tới email của bạn…", "Sending a 6-digit verification code to your email…")
                    : t(
                        "Đã gửi mã 6 số tới email của bạn. Mã có hiệu lực trong 5 phút.",
                        "A 6-digit verification code was sent to your email. Valid for 5 minutes.",
                      )}
                </p>
              </>
            )}
            {mode === "recovery" && (
              <>
                <div className="auth-mode-box__title">
                  <KeyRound size={15} />
                  <span>{t("Mã khôi phục", "Recovery code")}</span>
                </div>
                <p>
                  {t(
                    "Nhập một trong các mã khôi phục dùng một lần đã lưu khi bật 2FA.",
                    "Enter one of the single-use recovery codes saved when you enabled 2FA.",
                  )}
                </p>
              </>
            )}
          </div>

          <form
            className="flex flex-col gap-3.5"
            onSubmit={async (e) => {
              e.preventDefault();
              await verifyCode(code, mode === "email");
            }}
          >
            <ErrorMessage error={verifyError} />
            {mode === "recovery" ? (
              <div className="form-field">
                <label htmlFor="recovery-code">{t("Mã khôi phục", "Recovery code")}</label>
                <input
                  id="recovery-code"
                  name="code"
                  className="input otp-input otp-input--text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="one-time-code"
                  maxLength={40}
                  required
                  autoFocus
                />
              </div>
            ) : (
              <div className="form-field">
                <div className="flex items-center justify-between gap-2">
                  <label>
                    {mode === "email"
                      ? t("Mã xác thực 6 số qua email", "6-digit email verification code")
                      : t("Mã xác thực 6 số", "6-digit authentication code")}
                  </label>
                  {mode === "email" && (
                    <button
                      type="button"
                      className="auth-inline-link text-[12px]"
                      disabled={sendingEmail || seconds > 0}
                      onClick={() => void triggerEmailOtp()}
                    >
                      {sendingEmail
                        ? t("Đang gửi…", "Sending…")
                        : seconds > 0
                          ? t(`Gửi lại (${seconds}s)`, `Resend (${seconds}s)`)
                          : t("Gửi lại mã", "Resend code")}
                    </button>
                  )}
                </div>
                <SegmentedOtp
                  value={code}
                  onChange={setCode}
                  disabled={verifying}
                  label={mode === "email" ? t("Mã email", "Email code") : t("Mã xác thực", "Authentication code")}
                />
              </div>
            )}
            <button
              type="submit"
              className="auth-submit-btn"
              disabled={verifying || (mode === "recovery" ? !code.trim() : code.length < 6)}
            >
              {verifying ? t("Đang xác minh…", "Verifying…") : t("Xác minh", "Verify")}
              <ArrowRight size={15} />
            </button>
          </form>

          <div className="auth-divider">
            <span>{t("Hoặc xác minh bằng cách khác", "Or verify another way")}</span>
          </div>

          <div className="auth-alt-list">
            {mode !== "app" && (
              <button
                type="button"
                className="auth-alt-item"
                onClick={() => {
                  setMode("app");
                  setCode("");
                  setVerifyError(null);
                  lastAutoSubmitted.current = null;
                }}
              >
                <Smartphone size={15} />
                <span>{t("Dùng mã ứng dụng xác thực", "Use authenticator app code")}</span>
                <ChevronRight size={14} className="auth-alt-chevron" />
              </button>
            )}
            {mode !== "email" && available.data && (
              <button type="button" className="auth-alt-item" onClick={() => void triggerEmailOtp()}>
                <Mail size={15} />
                <span>{t("Gửi mã qua email", "Send code via email")}</span>
                <ChevronRight size={14} className="auth-alt-chevron" />
              </button>
            )}
            {mode !== "recovery" && (
              <button
                type="button"
                className="auth-alt-item"
                onClick={() => {
                  setMode("recovery");
                  setCode("");
                  setVerifyError(null);
                  lastAutoSubmitted.current = null;
                }}
              >
                <KeyRound size={15} />
                <span>{t("Dùng mã khôi phục", "Use a recovery code")}</span>
                <ChevronRight size={14} className="auth-alt-chevron" />
              </button>
            )}
          </div>

          {leave}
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

import { IntegrationsSettings } from "../components/IntegrationsSettings";
import { MailSettings } from "../components/MailSettings";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { api, flushDeletes } from "../api/client";
import { useBackups, useVulnerabilitySla } from "../api/queries";
import type { AlertSettings, AlertTestResult, AppAppearance, AuditEntry, AuditPage, VulnerabilitySlaSettings } from "../api/types";
import { ActionBadge, ActorAvatar, AuditDiffPills, extractAuditMeta } from "../components/History";
import { Icon, Logo } from "../components/Icon";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, ErrorMessage, Field, Form, Loaded, Pagination, Panel, SortTh, Status, Tabs, usePagination, useSort } from "../components/ui";
import { THEME_PRESETS, applyAppearance, getAppearance, subscribeAppearance } from "../lib/appearance";
import { describe, FIELDS_BY_LANG } from "../lib/changes";
import { dateTime, dateTimeFull, fileSize, fold, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { actionLabels, entityLabels, vulnSeverities } from "../lib/labels";
import { Select } from "./Servers";

export function System() {
  const t = useT();
  const [tab, setTab] = useState<"audit" | "backups" | "appearance" | "alerts" | "mail" | "sla" | "integrations">("audit");
  const subtitle = {
    audit: t("Theo dõi mọi thao tác thay đổi trên toàn hệ thống theo thời gian thực.", "Track every administrative and infrastructure change across the platform."),
    backups: t("Quản lý lịch sao lưu mã hóa tự động, sao lưu thủ công và trạng thái bản sao dự phòng.", "Manage encrypted automated backups, manual snapshots, and offsite redundancy."),
    appearance: t("Tùy chỉnh màu chủ đề và biểu tượng thương hiệu đồng bộ trên toàn ứng dụng.", "Customize the theme accent color and brand icon consistently across the workspace."),
    mail: t("Quản lý hộp thư SMTP theo quản trị viên và theo dõi thư đã gửi.", "Manage administrator SMTP accounts and delivery logs."),
    alerts: t("Cấu hình ngưỡng cảnh báo hết hạn và kênh gửi thông báo nội bộ qua LAN.", "Configure expiry thresholds and internal LAN notification channels."),
    sla: t("Đặt thời hạn khắc phục theo mức độ lỗ hổng và thời điểm cảnh báo.", "Set remediation deadlines by severity and choose when to warn about upcoming deadlines."),
    integrations: t("Kết nối InfraPlot với các nền tảng và ứng dụng bên ngoài như WikiHub và các tích hợp mở rộng.", "Connect InfraPlot with external platforms and tools such as WikiHub and future integrations."),
  }[tab];

  return (
    <Panel className="panel--fill !gap-4 !px-6 !py-5">
      <div className="flex flex-none flex-wrap items-start justify-between gap-3">
        <div>
          <h1>{t("Cài đặt hệ thống", "System settings")}</h1>
          <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>
        </div>
      </div>
      <Tabs
        label={t("Hệ thống", "System")}
        value={tab}
        onChange={setTab}
        items={[
          ["audit", t("Nhật ký", "Audit log")],
          ["backups", t("Sao lưu", "Backups")],
          ["appearance", t("Giao diện", "Appearance")],
          ["mail", "Email"],
          ["alerts", t("Cảnh báo", "Alerts")],
          ["sla", t("SLA Lỗ hổng ATTT", "Vulnerability SLA")],
          ["integrations", t("Tích hợp", "Integrations")],
        ]}
      />
      <div key={tab} className={`swap flex min-h-0 flex-1 flex-col gap-4 ${tab === "audit" || tab === "backups" || tab === "mail" ? "" : "scroll-hover overflow-y-auto pr-1"}`}>
        {tab === "audit" && <Audit />}
        {tab === "backups" && <Backups />}
        {tab === "appearance" && <AppearanceSettings />}
        {tab === "mail" && <MailSettings />}
        {tab === "alerts" && <AlertSettingsTab />}
        {tab === "sla" && <VulnerabilitySlaTab />}
        {tab === "integrations" && <IntegrationsSettings />}
      </div>
    </Panel>
  );
}

function VulnerabilitySlaTab() {
  const { lang, t } = useI18n();
  const query = useVulnerabilitySla();
  const client = useQueryClient();
  const severities = vulnSeverities(lang);
  const save = async (values: Record<string, string>) => {
    const settings: VulnerabilitySlaSettings = {
      critical_days: Number(values.critical_days),
      high_days: Number(values.high_days),
      medium_days: Number(values.medium_days),
      low_days: Number(values.low_days),
      info_days: Number(values.info_days),
      warn_days: Number(values.warn_days),
    };
    const updated = await api<VulnerabilitySlaSettings>("PUT", "/settings/vulnerability-sla", settings);
    client.setQueryData(["vulnerability-sla"], updated);
    void client.invalidateQueries({ queryKey: ["issues"] });
    toast(t("Đã lưu SLA lỗ hổng ATTT", "Vulnerability SLA saved"));
  };

  return (
    <Loaded query={query}>
      {(settings) => (
        <section className="profile-card flex-none">
          <div className="profile-card__head">
            <div>
              <h2>{t("Thời hạn khắc phục (ngày)", "Remediation deadlines (days)")}</h2>
              <p>{t(
                "Nhập từ 1 đến 365 ngày cho mỗi mức độ. Áp dụng cho lỗ hổng mới khi chưa chỉ định hạn xử lý.",
                "Enter 1–365 days per severity. These defaults apply to new vulnerabilities without an explicit due date.",
              )}</p>
            </div>
          </div>
          <div className="profile-card__body">
            <Form submit={t("Lưu SLA", "Save SLA")} onSubmit={save}>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {(["critical", "high", "medium", "low", "info"] as const).map((severity) => (
                  <Field
                    key={severity}
                    name={`${severity}_days`}
                    label={severities[severity]?.[0] ?? severity}
                    type="number"
                    min={1}
                    max={365}
                    step={1}
                    required
                    defaultValue={settings[`${severity}_days`]}
                  />
                ))}
                <Field
                  name="warn_days"
                  label={t("Báo trước (ngày)", "Warning window (days)")}
                  hint={t("Báo trước hạn xử lý hoặc hạn chấp nhận rủi ro từ 1 đến 60 ngày.", "Warn 1–60 days before the due date or the end of a risk acceptance period.")}
                  type="number"
                  min={1}
                  max={60}
                  step={1}
                  required
                  defaultValue={settings.warn_days}
                />
              </div>
            </Form>
          </div>
        </section>
      )}
    </Loaded>
  );
}

function AppearanceSettings() {
  const t = useT();
  const current = useSyncExternalStore(subscribeAppearance, getAppearance);
  const [draftColor, setDraftColor] = useState(current.theme_color);
  const [customHex, setCustomHex] = useState(current.theme_color.startsWith("#") ? current.theme_color : "#4f46e5");
  const [pendingIconFile, setPendingIconFile] = useState<File | null>(null);
  const [pendingIconUrl, setPendingIconUrl] = useState<string | null>(null);
  const [pendingResetIcon, setPendingResetIcon] = useState(false);
  const [loginTagline, setLoginTagline] = useState(current.login_tagline);
  const [loginHeadline, setLoginHeadline] = useState(current.login_headline);
  const [loginSubheading, setLoginSubheading] = useState(current.login_subheading);
  const [loginFooter, setLoginFooter] = useState(current.login_footer);
  const [loginNotice, setLoginNotice] = useState(current.login_notice);
  const [pendingLoginFile, setPendingLoginFile] = useState<File | null>(null);
  const [pendingLoginUrl, setPendingLoginUrl] = useState<string | null>(null);
  const [pendingResetLoginImg, setPendingResetLoginImg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const loginImgRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (pendingIconUrl) URL.revokeObjectURL(pendingIconUrl);
    };
  }, [pendingIconUrl]);

  useEffect(() => {
    return () => {
      if (pendingLoginUrl) URL.revokeObjectURL(pendingLoginUrl);
    };
  }, [pendingLoginUrl]);

  const presetLabel = (id: string, fallback: string) =>
    ({
      monochrome: t("Đơn sắc", "Monochrome"),
      slate: t("Đá phiến", "Slate"),
      navy: t("Xanh hải quân", "Deep Navy"),
      cobalt: t("Xanh dương", "Cobalt"),
      sky: t("Xanh da trời", "Sky"),
      cyan: t("Xanh lơ", "Cyan"),
      teal: t("Mòng két", "Teal"),
      emerald: t("Xanh ngọc", "Emerald"),
      forest: t("Xanh rừng", "Forest"),
      indigo: t("Chàm", "Indigo"),
      violet: t("Tím lam", "Violet"),
      purple: t("Tím", "Purple"),
      fuchsia: t("Hồng tím", "Fuchsia"),
      rose: t("Đỏ hồng", "Rose"),
      crimson: t("Đỏ thẫm", "Crimson"),
      orange: t("Cam", "Orange"),
      amber: t("Hổ phách", "Amber"),
      bronze: t("Nâu đồng", "Bronze"),
    })[id] ?? fallback;

  const isValidHex = /^#[0-9a-fA-F]{6}$/.test(customHex);
  const colorChanged = draftColor !== current.theme_color;
  const loginTextChanged =
    loginTagline !== current.login_tagline ||
    loginHeadline !== current.login_headline ||
    loginSubheading !== current.login_subheading ||
    loginFooter !== current.login_footer ||
    loginNotice !== current.login_notice;
  const iconChanged = pendingIconFile !== null || (pendingResetIcon && current.icon_version > 0);
  const loginImgChanged = pendingLoginFile !== null || (pendingResetLoginImg && current.login_image_version > 0);
  const isDirty = colorChanged || loginTextChanged || iconChanged || loginImgChanged;

  const chooseLoginImage = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 5 * 1024 * 1024) {
      setError(t("Ảnh trang đăng nhập tối đa 5 MB.", "Login image must be at most 5 MB."));
      return;
    }
    if (pendingLoginUrl) URL.revokeObjectURL(pendingLoginUrl);
    setPendingLoginFile(file);
    setPendingLoginUrl(URL.createObjectURL(file));
    setPendingResetLoginImg(false);
  };

  const markResetLoginImage = () => {
    setError(null);
    if (pendingLoginUrl) URL.revokeObjectURL(pendingLoginUrl);
    setPendingLoginFile(null);
    setPendingLoginUrl(null);
    setPendingResetLoginImg(true);
  };

  const chooseIconFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 1024 * 1024) {
      setError(t("Icon ứng dụng tối đa 1 MB.", "Application icon must be at most 1 MB."));
      return;
    }
    if (pendingIconUrl) URL.revokeObjectURL(pendingIconUrl);
    setPendingIconFile(file);
    setPendingIconUrl(URL.createObjectURL(file));
    setPendingResetIcon(false);
  };

  const markResetIcon = () => {
    setError(null);
    if (pendingIconUrl) URL.revokeObjectURL(pendingIconUrl);
    setPendingIconFile(null);
    setPendingIconUrl(null);
    setPendingResetIcon(true);
  };

  const discardChanges = () => {
    setError(null);
    setDraftColor(current.theme_color);
    setCustomHex(current.theme_color.startsWith("#") ? current.theme_color : "#4f46e5");
    setLoginTagline(current.login_tagline);
    setLoginHeadline(current.login_headline);
    setLoginSubheading(current.login_subheading);
    setLoginFooter(current.login_footer);
    setLoginNotice(current.login_notice);
    if (pendingIconUrl) URL.revokeObjectURL(pendingIconUrl);
    if (pendingLoginUrl) URL.revokeObjectURL(pendingLoginUrl);
    setPendingIconFile(null);
    setPendingIconUrl(null);
    setPendingResetIcon(false);
    setPendingLoginFile(null);
    setPendingLoginUrl(null);
    setPendingResetLoginImg(false);
  };

  const saveAll = async () => {
    if (!isDirty) return;
    setBusy(true);
    setError(null);
    try {
      let latest = current;
      if (colorChanged || loginTextChanged) {
        latest = await api<AppAppearance>("PATCH", "/settings/appearance", {
          theme_color: draftColor,
          login_tagline: loginTagline,
          login_headline: loginHeadline,
          login_subheading: loginSubheading,
          login_footer: loginFooter,
          login_notice: loginNotice,
        });
      }
      if (pendingIconFile) {
        await flushDeletes();
        const res = await fetch("/api/v1/settings/icon", { method: "PUT", credentials: "same-origin", body: pendingIconFile });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(
            errBody?.message ||
              t("Chỉ hỗ trợ ảnh PNG, SVG, JPG hoặc WebP (tối đa 1 MB).", "Only PNG, SVG, JPG, or WebP images (up to 1 MB) are supported."),
          );
        }
        latest = (await res.json()) as AppAppearance;
      } else if (pendingResetIcon && current.icon_version > 0) {
        latest = await api<AppAppearance>("DELETE", "/settings/icon");
      }
      if (pendingLoginFile) {
        await flushDeletes();
        const res = await fetch("/api/v1/settings/login-image", { method: "PUT", credentials: "same-origin", body: pendingLoginFile });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(
            errBody?.message ||
              t("Chỉ hỗ trợ ảnh PNG, JPG hoặc WebP (tối đa 5 MB).", "Only PNG, JPG, or WebP images (up to 5 MB) are supported."),
          );
        }
        latest = (await res.json()) as AppAppearance;
      } else if (pendingResetLoginImg && current.login_image_version > 0) {
        latest = await api<AppAppearance>("DELETE", "/settings/login-image");
      }
      applyAppearance(latest);
      if (pendingIconUrl) URL.revokeObjectURL(pendingIconUrl);
      if (pendingLoginUrl) URL.revokeObjectURL(pendingLoginUrl);
      setPendingIconFile(null);
      setPendingIconUrl(null);
      setPendingResetIcon(false);
      setPendingLoginFile(null);
      setPendingLoginUrl(null);
      setPendingResetLoginImg(false);
      setDraftColor(latest.theme_color);
      setLoginTagline(latest.login_tagline);
      setLoginHeadline(latest.login_headline);
      setLoginSubheading(latest.login_subheading);
      setLoginFooter(latest.login_footer);
      setLoginNotice(latest.login_notice);
      toast(t("Đã lưu cài đặt giao diện", "Appearance settings saved"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Không lưu được cài đặt giao diện.", "Failed to save appearance settings."));
    } finally {
      setBusy(false);
    }
  };

  const activePreset = THEME_PRESETS.find((p) => p.id === draftColor);
  const previewAccent = activePreset ? activePreset.light.accent : /^#[0-9a-fA-F]{6}$/.test(draftColor) ? draftColor : "#18181b";
  const showResetIconBtn = (current.icon_version > 0 && !pendingResetIcon) || pendingIconFile !== null;

  const renderPreviewIcon = (size: number, onDark = false) => {
    if (pendingIconUrl) {
      return (
        <img
          src={pendingIconUrl}
          alt="Brand icon"
          width={size}
          height={size}
          style={{ width: size, height: size, borderRadius: Math.max(3, Math.round(size * 0.22)), objectFit: "cover" }}
        />
      );
    }
    if (pendingResetIcon || current.icon_version === 0) {
      const pillar = onDark ? "#ffffff" : "currentColor";
      const wing = onDark ? `color-mix(in srgb, ${previewAccent} 62%, #ffffff)` : previewAccent;
      return (
        <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" style={{ flex: "none" }}>
          <rect x="6" y="6" width="6.5" height="24" rx="2" fill={pillar} />
          <path
            d="M16 6H23.5C27.9 6 31.5 9.6 31.5 14C31.5 18.4 27.9 22 23.5 22H16V16.2H23.2C24.5 16.2 25.5 15.2 25.5 14C25.5 12.8 24.5 11.8 23.2 11.8H16V6Z"
            fill={wing}
          />
          <rect x="16" y="25" width="6.5" height="5" rx="1.5" fill={wing} fillOpacity="0.6" />
        </svg>
      );
    }
    return <Logo size={size} />;
  };

  return (
    <div className="appear-grid pb-4">
      <div className="flex min-w-0 flex-col gap-4">
        {error && <ErrorMessage error={new Error(error)} />}

        {/* Card 1: Theme Color */}
        <section className="profile-card">
          <div className="profile-card__head">
            <div>
              <h2>{t("Màu chủ đề ứng dụng", "Application theme color")}</h2>
              <p>
                {t(
                  "Chọn màu để xem trước ở khung bên phải, sau đó bấm Lưu thay đổi để áp dụng toàn hệ thống.",
                  "Pick a color to preview on the right, then click Save changes to apply across the workspace.",
                )}
              </p>
            </div>
            <span className="tag mono">
              {activePreset ? presetLabel(activePreset.id, activePreset.label) : draftColor}
            </span>
          </div>
          <div className="profile-card__body !gap-4">
            <div className="appear-swatches" role="radiogroup" aria-label={t("Chọn màu chủ đề", "Select theme color")}>
              {THEME_PRESETS.map((preset) => {
                const active = draftColor === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    className={`appear-swatch ${active ? "is-active" : ""}`}
                    onClick={() => setDraftColor(preset.id)}
                  >
                    <span className="appear-swatch__dot" style={{ background: preset.swatch }} />
                    <span className="min-w-0 flex-1 truncate text-left">{presetLabel(preset.id, preset.label)}</span>
                    {active && <Icon name="check" size={14} className="text-accent" />}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5">
              <div className="flex items-center gap-2.5">
                <span className="text-[12.5px] font-medium text-muted">{t("Màu tùy chỉnh", "Custom hex")}</span>
                <label className="appear-hex-box">
                  <input
                    type="color"
                    value={isValidHex ? customHex : "#4f46e5"}
                    onChange={(event) => {
                      setCustomHex(event.target.value);
                      setDraftColor(event.target.value);
                    }}
                    className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                  />
                  <input
                    type="text"
                    value={customHex}
                    maxLength={7}
                    aria-label={t("Mã màu hex", "Hex color code")}
                    onChange={(event) => {
                      const val = event.target.value;
                      setCustomHex(val);
                      if (/^#[0-9a-fA-F]{6}$/.test(val)) setDraftColor(val);
                    }}
                    className="mono w-[70px] border-0 bg-transparent text-[12.5px] text-text outline-none"
                  />
                </label>
              </div>
              <Button small disabled={busy || !isValidHex || draftColor === customHex} onClick={() => setDraftColor(customHex)}>
                {t("Chọn màu này", "Use custom color")}
              </Button>
            </div>
          </div>
        </section>

        {/* Card 2: App Icon */}
        <section className="profile-card">
          <div className="profile-card__head">
            <div>
              <h2>{t("Icon ứng dụng", "Application icon")}</h2>
              <p>
                {t(
                  "Hiển thị đồng bộ ở thanh điều hướng bên trái, trang đăng nhập và tab trình duyệt.",
                  "Displayed consistently in the sidebar, sign-in screen, and browser tab.",
                )}
              </p>
            </div>
            {showResetIconBtn && (
              <Button small variant="quiet" disabled={busy} onClick={markResetIcon}>
                <Icon name="restore" size={13} />
                {t("Khôi phục mặc định", "Reset default")}
              </Button>
            )}
          </div>
          <div className="profile-card__body">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/svg+xml,image/jpeg,image/webp"
              className="sr-only"
              onChange={(event) => {
                chooseIconFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-16 w-16 flex-none items-center justify-center rounded-[12px] border border-border bg-subtle">
                {renderPreviewIcon(36)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-text">{t("Tải lên biểu tượng tùy chỉnh", "Upload custom brand icon")}</div>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  {pendingIconFile
                    ? t(`Đã chọn: ${pendingIconFile.name} (bấm Lưu thay đổi để áp dụng)`, `Selected: ${pendingIconFile.name} (click Save changes to apply)`)
                    : pendingResetIcon
                      ? t("Sẽ khôi phục icon mặc định khi bấm Lưu thay đổi.", "Default icon will be restored on Save.")
                      : t("Hỗ trợ PNG, SVG, JPG hoặc WebP vuông, dung lượng tối đa 1 MB.", "Square PNG, SVG, JPG, or WebP up to 1 MB.")}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Button small disabled={busy} onClick={() => fileRef.current?.click()}>
                    <Icon name="upload" size={13} />
                    {t("Chọn icon mới", "Choose icon")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Card 3: 2-Panel Login Screen Customization */}
        <section className="profile-card">
          <div className="profile-card__head">
            <div>
              <h2>{t("Trang đăng nhập (2 panel)", "Login page (2-panel)")}</h2>
              <p>
                {t(
                  "Tùy chỉnh ảnh minh họa, nội dung giới thiệu ở panel trái và khung thông báo/liên hệ ở chân thẻ đăng nhập bên phải.",
                  "Customize the showcase image and copy on the left panel, plus the announcement notice at the bottom of the sign-in card.",
                )}
              </p>
            </div>
            {(pendingLoginUrl || (current.login_image_version > 0 && !pendingResetLoginImg)) && (
              <Button small variant="quiet" disabled={busy} onClick={markResetLoginImage}>
                <Icon name="restore" size={13} />
                {t("Gỡ ảnh", "Remove image")}
              </Button>
            )}
          </div>
          <div className="profile-card__body !gap-3.5">
            <input
              ref={loginImgRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(event) => {
                chooseLoginImage(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-20 w-36 flex-none items-center justify-center overflow-hidden rounded-[10px] border border-border bg-subtle">
                {pendingLoginUrl ? (
                  <img src={pendingLoginUrl} alt="" className="h-full w-full object-cover" />
                ) : current.login_image_version > 0 && !pendingResetLoginImg ? (
                  <img src={`/api/v1/settings/login-image?v=${current.login_image_version}`} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="px-2 text-center text-[11px] text-muted">{t("Sơ đồ mặc định", "Default preview")}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-text">{t("Ảnh panel trái", "Left showcase photo")}</div>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  {pendingLoginFile
                    ? t(`Đã chọn: ${pendingLoginFile.name} (bấm Lưu thay đổi để áp dụng)`, `Selected: ${pendingLoginFile.name} (click Save changes to apply)`)
                    : pendingResetLoginImg
                      ? t("Sẽ dùng lại khung sơ đồ mặc định khi bấm Lưu thay đổi.", "Default topology preview will be restored on Save.")
                      : t("Hỗ trợ ảnh ngang 16:9 (PNG, JPG, WebP tối đa 5 MB). Để trống để dùng khung sơ đồ mặc định.", "Landscape 16:9 PNG, JPG, or WebP up to 5 MB. Leave empty for the default topology preview.")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button small disabled={busy} onClick={() => loginImgRef.current?.click()}>
                    <Icon name="upload" size={13} />
                    {t("Chọn ảnh", "Choose photo")}
                  </Button>
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="form-field">
                <label htmlFor="lp-tagline">{t("Dòng giới thiệu ngắn (Tagline)", "Tagline")}</label>
                <input
                  id="lp-tagline"
                  className="input"
                  value={loginTagline}
                  maxLength={120}
                  disabled={busy}
                  placeholder={t("Không gian quản trị hạ tầng tập trung", "Centralized infrastructure workspace")}
                  onChange={(e) => setLoginTagline(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="lp-headline">{t("Tiêu đề chính (Headline)", "Headline")}</label>
                <input
                  id="lp-headline"
                  className="input"
                  value={loginHeadline}
                  maxLength={160}
                  disabled={busy}
                  placeholder={t("Vẽ rõ hạ tầng. Nắm chắc từng server.", "Map your infrastructure. Know every server.")}
                  onChange={(e) => setLoginHeadline(e.target.value)}
                />
              </div>
            </div>
            <div className="form-field">
              <label htmlFor="lp-subheading">{t("Mô tả ngắn (Subheading)", "Subheading")}</label>
              <textarea
                id="lp-subheading"
                rows={2}
                className="input !h-auto py-2"
                value={loginSubheading}
                maxLength={360}
                disabled={busy}
                placeholder={t("Một không gian duy nhất cho dự án, server, sơ đồ mạng…", "One clean workspace for projects, servers, topology maps…")}
                onChange={(e) => setLoginSubheading(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="lp-footer">{t("Dòng chân trang panel trái", "Left panel footer")}</label>
              <input
                id="lp-footer"
                className="input"
                value={loginFooter}
                maxLength={160}
                disabled={busy}
                placeholder={t("Dành cho các đội ngũ vận hành đề cao sự rõ ràng và bảo mật.", "Made for focused ops teams that value clarity and security.")}
                onChange={(e) => setLoginFooter(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="lp-notice">{t("Thông báo dưới khung đăng nhập (panel phải)", "Sign-in card announcement notice")}</label>
              <textarea
                id="lp-notice"
                rows={2}
                className="input !h-auto py-2"
                value={loginNotice}
                maxLength={500}
                disabled={busy}
                placeholder={t("Ví dụ: Cấp/Reset tài khoản liên hệ Team DevOps · admin@example.com", "e.g. For account/reset support contact DevOps · admin@example.com")}
                onChange={(e) => setLoginNotice(e.target.value)}
              />
            </div>
          </div>
        </section>

        {/* Sticky Save / Discard Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-border bg-surface px-4 py-3">
          <div className="text-[12.5px]">
            {isDirty ? (
              <span className="inline-flex items-center gap-2 font-medium text-warn">
                <span className="h-2 w-2 rounded-full bg-warn" />
                {t("Có thay đổi chưa lưu", "You have unsaved changes")}
              </span>
            ) : (
              <span className="text-muted">{t("Mọi thay đổi đã được lưu.", "All changes are saved.")}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isDirty && (
              <Button disabled={busy} onClick={discardChanges}>
                {t("Hủy thay đổi", "Discard")}
              </Button>
            )}
            <Button variant="primary" disabled={busy || !isDirty} onClick={() => void saveAll()}>
              {busy ? t("Đang lưu…", "Saving…") : t("Lưu thay đổi", "Save changes")}
            </Button>
          </div>
        </div>
      </div>

      {/* Right Column: True-to-App Live Preview */}
      <aside className="profile-card self-start">
        <div className="profile-card__head">
          <div>
            <h2>{t("Xem trước trực tiếp", "Live preview")}</h2>
            <p>{t("Mô phỏng chính xác sidebar, thanh trên và bảng làm việc theo lựa chọn hiện tại.", "Preview how the sidebar, topbar, and workspace look with your selected theme.")}</p>
          </div>
        </div>
        <div className="profile-card__body !gap-3">
          <div className="overflow-hidden rounded-[10px] border border-border bg-surface shadow-xs">
            {/* Browser tab strip */}
            <div className="flex items-center gap-2 border-b border-border bg-subtle px-3 py-1.5">
              <div className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-border-strong" />
                <span className="h-2 w-2 rounded-full bg-border-strong" />
                <span className="h-2 w-2 rounded-full bg-border-strong" />
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-t-md border border-b-0 border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-text">
                {renderPreviewIcon(12)}
                <span>InfraPlot</span>
              </span>
            </div>

            {/* Miniature App Shell: Sidebar + Main */}
            <div className="grid min-h-[290px] grid-cols-[136px_minmax(0,1fr)]">
              {/* Mini MinIO-style Sidebar */}
              <div
                className="flex flex-col justify-between py-2.5 text-white"
                style={{
                  background: `linear-gradient(180deg, color-mix(in srgb, ${previewAccent} 44%, #181a24) 0%, color-mix(in srgb, ${previewAccent} 32%, #151722) 55%, color-mix(in srgb, ${previewAccent} 22%, #12141e) 100%)`,
                }}
              >
                <div>
                  <div className="mx-2.5 mb-2.5 border-b border-white/12 pb-2">
                    <div className="flex items-center gap-1.5">
                      {renderPreviewIcon(14, true)}
                      <span
                        className="text-[11px] font-bold tracking-[0.16em]"
                        style={{ color: `color-mix(in srgb, ${previewAccent} 55%, #ffffff)` }}
                      >
                        INFRASTRUCTURE
                      </span>
                    </div>
                    <div className="mt-1 text-[12px] leading-none tracking-[0.05em]">
                      <strong className="font-extrabold">INFRA</strong>
                      <span className="font-light opacity-90">PLOT</span>
                    </div>
                  </div>

                  <div className="mx-2.5 mb-1 border-b border-white/12 pb-1 text-[11px] font-semibold text-white/90">
                    {t("Quản lý dự án", "Project management")}
                  </div>
                  <div
                    className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-white"
                    style={{
                      background: `linear-gradient(90deg, rgba(255,255,255,0.03) 0%, color-mix(in srgb, ${previewAccent} 38%, rgba(255,255,255,0.22)) 100%)`,
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-white/65 bg-black/20">
                        <Icon name="home" size={9} />
                      </span>
                      {t("Tổng quan", "Overview")}
                    </span>
                    <span className="rounded-full bg-white/15 px-1.5 text-[11px]">15</span>
                  </div>
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-white/75">
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/15">
                      <Icon name="folder" size={9} />
                    </span>
                    {t("Dự án", "Projects")}
                  </div>
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-white/75">
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/15">
                      <Icon name="key" size={9} />
                    </span>
                    {t("Tên miền & SSL", "Domains & SSL")}
                  </div>
                </div>

                <div className="mx-2.5 border-t border-white/12 pt-2">
                  <div className="flex items-center gap-1.5 text-[11px] text-white/80">
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-white/20 bg-white/15 text-[11px] font-semibold">
                      TQ
                    </span>
                    <span className="truncate">Admin</span>
                  </div>
                </div>
              </div>

              {/* Mini Main Workspace */}
              <div className="flex min-w-0 flex-col bg-subtle/40">
                {/* Mini Topbar */}
                <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5">
                  <span className="truncate text-[11px] text-muted">
                    {t("Quản lý dự án", "Project management")} <span className="mx-0.5">›</span>{" "}
                    <b className="font-semibold text-text">{t("Tổng quan", "Overview")}</b>
                  </span>
                  <span className="rounded border border-border bg-subtle/60 px-2 py-0.5 text-[11px] text-muted">
                    ⌘K
                  </span>
                </div>

                {/* Mini Content Card */}
                <div className="m-2.5 flex flex-1 flex-col gap-2.5 rounded-lg border border-border bg-surface p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-text">{t("Tổng quan", "Overview")}</span>
                    <span
                      className="inline-flex items-center gap-1 rounded-[5px] px-2 py-1 text-[11px] font-medium text-white"
                      style={{ background: previewAccent }}
                    >
                      <Icon name="plus" size={10} />
                      {t("Thêm server", "Add server")}
                    </span>
                  </div>

                  {/* Mini Tabs */}
                  <div className="flex gap-3 border-b border-border text-[11px]">
                    <span
                      className="pb-1 font-semibold"
                      style={{ color: previewAccent, borderBottom: `2px solid ${previewAccent}` }}
                    >
                      {t("Tất cả (112)", "All (112)")}
                    </span>
                    <span className="pb-1 text-muted">{t("Cần xử lý (3)", "Attention (3)")}</span>
                  </div>

                  {/* Mini Tree Table */}
                  <div className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border text-[11px]">
                    <div
                      className="flex items-center justify-between bg-surface px-2 py-1.5 font-semibold text-text"
                      style={{ boxShadow: `inset 2.5px 0 0 ${previewAccent}` }}
                    >
                      <span className="flex items-center gap-1.5">
                        <Icon name="folder" size={10} className="text-muted" />
                        Core API
                        <span className="mono rounded bg-subtle px-1 text-[11px] font-normal text-muted">CORE</span>
                      </span>
                      <span className="rounded-full bg-subtle px-1.5 text-[11px] text-muted">2</span>
                    </div>
                    <div className="flex items-center justify-between bg-subtle/30 px-2 py-1.5 pl-4">
                      <span className="flex items-center gap-1.5 border-l border-border pl-2 font-medium text-text">
                        app-prod-01
                      </span>
                      <span className="mono text-[11px] text-muted">10.20.20.108</span>
                      <span className="text-[11px] font-medium text-ok">● Active</span>
                    </div>
                    <div className="flex items-center justify-between bg-subtle/30 px-2 py-1.5 pl-4">
                      <span className="flex items-center gap-1.5 border-l border-border pl-2 font-medium text-text">
                        db-prod-01
                      </span>
                      <span className="mono text-[11px] text-muted">10.20.31.107</span>
                      <span className="text-[11px] font-medium text-ok">● Active</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

function Audit() {
  const { lang, t } = useI18n();
  const entities = entityLabels(lang);
  const actions = actionLabels(lang);
  const entityLabel = (entity: string) => {
    if (entity === "report") return t("Báo cáo", "Report");
    if (entity === "system") return t("Hệ thống", "System");
    const name = entities[entity];
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : entity.replaceAll("_", " ");
  };
  const actorName = (entry: AuditEntry) => (entry.actor_email === "system" ? t("Hệ thống", "System") : entry.actor_email.split("@")[0]);
  const [entity, setEntity] = useState("");
  const [action, setAction] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const params = new URLSearchParams();
  if (entity) params.set("entity", entity);
  if (action) params.set("action", action);
  if (from) params.set("from", new Date(from + "T00:00").toISOString());
  if (to) {
    // The next local midnight can be 23 or 25 hours away.
    const end = new Date(to + "T12:00");
    end.setHours(24, 0, 0, 0);
    params.set("to", end.toISOString());
  }
  if (q) {
    params.set("q", q);
    const words = fold(q).split(/\s+/);
    const addLabels = (param: string, labels: Record<string, string>) => {
      const matching = Object.entries(labels).filter(([, label]) => {
        const text = fold(label);
        return words.some((word) => text.includes(word));
      });
      if (matching.length) params.set(param, JSON.stringify(Object.fromEntries(matching)));
    };
    addLabels("q_actions", actions);
    addLabels("q_entities", { ...entities, server: "Máy chủ Server", system: entityLabel("system"), report: entityLabel("report") });
    addLabels("q_fields", FIELDS_BY_LANG[lang]);
  }
  const filters = params.toString();
  const audit = useInfiniteQuery({
    queryKey: ["audit", filters],
    queryFn: ({ pageParam }) => {
      const queryParams = new URLSearchParams(filters);
      if (pageParam) queryParams.set("before", String(pageParam));
      return api<AuditPage>("GET", `/audit?${queryParams}`);
    },
    initialPageParam: 0,
    getNextPageParam: (page) => page.next,
    gcTime: 0,
  });
  const entries = audit.data?.pages.flatMap((page) => page.entries) ?? [];
  const lastPage = audit.data?.pages.at(-1);
  const limited = lastPage?.scan_limited;
  const actionOptions = Object.entries(actions).map(([key, label]) => [
    key, label.replace(/^./, (c) => c.toUpperCase()),
  ] as const);
  const { sorted, sort, toggle: toggleSort } = useSort(
    entries,
    (entry, key: "at" | "actor" | "action" | "entity" | "detail") => {
      switch (key) {
        case "at":
          return entry.at;
        case "actor":
          return actorName(entry);
        case "action":
          return entry.action;
        case "entity":
          return entityLabel(entry.entity);
        case "detail":
          return describe(entry, lang);
      }
    },
  );
  const paged = usePagination(sorted, 25);

  const clear = () => {
    setQuery("");
    setQ("");
    setEntity("");
    setAction("");
    setFrom("");
    setTo("");
    paged.setPage(0);
  };
  const continuation = limited && (
    <div className="cluster flex-wrap text-muted">
      {lastPage.scanned_through && (
        <span>
          {t("Đã tìm đến", "Searched back to")}{" "}
          <time dateTime={lastPage.scanned_through}>{dateTimeFull(lastPage.scanned_through)}</time>.
        </span>
      )}
      {t("Chưa tìm trong các dòng cũ hơn.", "Older entries haven’t been searched yet.")}
      <Button small disabled={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>
        {t("Tiếp tục tìm", "Continue searching")}
      </Button>
    </div>
  );

  return (
    <>
      <div className="cluster flex-none flex-wrap">
        <input
          className="input !w-[260px] max-w-full"
          maxLength={200}
          type="search"
          aria-label={t("Lọc nhật ký", "Filter audit log")}
          placeholder={t("Lọc người thực hiện, đối tượng, chi tiết…", "Filter by actor, target, or details…")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            paged.setPage(0);
          }}
        />
        <Select
          label={t("Mọi đối tượng", "All entities")}
          value={entity}
          onChange={(value) => {
            setEntity(value);
            paged.setPage(0);
          }}
          options={Object.entries(entities)
            .map(([key]) => [key, entityLabel(key)] as const)}
        />
        {actionOptions.length > 1 && (
          <Select
            label={t("Mọi hành động", "All actions")}
            value={action}
            onChange={(value) => {
              setAction(value);
              paged.setPage(0);
            }}
            options={actionOptions}
          />
        )}
        <label className="cluster">
          {t("Từ", "From")}
          <input type="date" className="input !w-auto" value={from} max={to}
            onChange={(event) => { setFrom(event.target.value); paged.setPage(0); }} />
        </label>
        <label className="cluster">
          {t("Đến", "To")}
          <input type="date" className="input !w-auto" value={to} min={from}
            onChange={(event) => { setTo(event.target.value); paged.setPage(0); }} />
        </label>
        {(query || filters) && (
          <button type="button" className="link" onClick={clear}>
            {t("Xóa bộ lọc", "Clear filters")}
          </button>
        )}
        <div className="flex-1" />
        <span className="tag inline-flex items-center gap-1.5 text-muted">
          <Icon name="lock" size={12} />
          {t("Chỉ đọc · Bất biến", "Read-only · Immutable")}
        </span>
      </div>
      <Loaded query={audit} skeleton="table">
        {() => {
          if (!entries.length) {
            if (limited) return continuation;
            return filters ? (
              <Empty title={t("Không có dòng nhật ký nào khớp", "No matching audit entries")}>
                <Button onClick={clear}>{t("Xóa bộ lọc", "Clear filters")}</Button>
              </Empty>
            ) : (
              <Empty title={t("Chưa có nhật ký nào", "No audit entries yet")} />
            );
          }
          return (
            <>
              {continuation}
              {audit.hasNextPage && <small className="text-muted">{t("Chỉ sắp xếp các dòng đã tải.", "Sorting applies to loaded entries only.")}</small>}
              <div className="table-scroll scroll-hover">
                <table className="table table--wrap min-w-[1040px]">
                  <thead>
                    <tr>
                      <SortTh col="at" sort={sort} onSort={toggleSort} className="w-[168px]">{t("Thời điểm", "Time")}</SortTh>
                      <SortTh col="actor" sort={sort} onSort={toggleSort} className="w-[210px]">{t("Người thực hiện", "Actor")}</SortTh>
                      <SortTh col="action" sort={sort} onSort={toggleSort} className="w-[196px]">{t("Hành động", "Action")}</SortTh>
                      <SortTh col="entity" sort={sort} onSort={toggleSort} className="w-[168px]">{t("Đối tượng", "Entity")}</SortTh>
                      <SortTh col="detail" sort={sort} onSort={toggleSort}>{t("Chi tiết", "Details")}</SortTh>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.items.map((entry) => {
                      const { targetName, targetHref, diffs, summaryPills } = extractAuditMeta(entry);
                      return (
                        <tr key={entry.id}>
                          <td className="mono whitespace-nowrap text-[12px] text-muted tabular-nums">
                            <time dateTime={entry.at}>{dateTimeFull(entry.at)}</time>
                          </td>
                          <td className="!overflow-visible ![text-overflow:clip]" title={entry.actor_email}>
                            <span className="flex min-w-0 items-center gap-2 font-medium text-text">
                              <ActorAvatar email={entry.actor_email} />
                              <span className="break-all whitespace-normal">{actorName(entry)}</span>
                            </span>
                          </td>
                          <td className="!overflow-visible ![text-overflow:clip] !whitespace-normal">
                            <ActionBadge action={entry.action} lang={lang} />
                          </td>
                          <td className="!overflow-visible ![text-overflow:clip] !whitespace-normal">
                            <span className="tag !text-[11px]">{entityLabel(entry.entity)}</span>
                          </td>
                          <td>
                            <div className="text-[13px]">
                              {targetName ? (
                                targetHref ? (
                                  <Link to={targetHref} className="link font-medium">
                                    {targetName}
                                  </Link>
                                ) : (
                                  <span className="font-medium text-text">{targetName}</span>
                                )
                              ) : (
                                <span>{describe(entry, lang)}</span>
                              )}
                            </div>
                            <AuditDiffPills diffs={diffs} summaryPills={summaryPills} />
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
                unit={t("dòng", "entries")}
                extra={
                  audit.hasNextPage && !limited && (
                    <Button small disabled={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>
                      {audit.isFetchingNextPage ? t("Đang tải…", "Loading…") : t("Tải thêm cũ hơn", "Load older")}
                    </Button>
                  )
                }
              />
            </>
          );
        }}
      </Loaded>
    </>
  );
}

function Backups() {
  const t = useT();
  const backups = useBackups();
  const backupKind = (name: string) => {
    if (name.includes("nightly")) return t("Hằng ngày", "Nightly");
    if (name.includes("pre-upgrade")) return t("Trước nâng cấp", "Pre-upgrade");
    if (name.includes("manual")) return t("Thủ công", "Manual");
    return t("Sao lưu", "Backup");
  };
  return (
    <Loaded query={backups} skeleton="table">
      {(data) =>
        data.configured ? (
          <>
            {/* Bento KPI Strip */}
            <div className="proj-stats flex-none">
              <div className="proj-stat">
                <div className="proj-stat__head">
                  <span>{t("Bản sao lưu", "Backups")}</span>
                  <Icon name="archive" size={15} />
                </div>
                <div className="proj-stat__val">{number(data.files.length)}</div>
                <div className="proj-stat__sub">
                  <Status tone={data.stale ? "warn" : "ok"} live>
                    {data.stale ? t("Quá 26 giờ chưa chạy", "No backup in 26h") : t("Đang chạy hằng ngày", "Nightly schedule OK")}
                  </Status>
                </div>
              </div>
              <div className="proj-stat">
                <div className="proj-stat__head">
                  <span>{t("Gần nhất", "Latest backup")}</span>
                  <Icon name="activity" size={15} />
                </div>
                <div className="proj-stat__val !text-[18px] mono truncate">
                  {data.files[0] ? dateTime(data.files[0].at) : t("Chưa có", "None")}
                </div>
                <div className="proj-stat__sub truncate">
                  {data.files[0] ? backupKind(data.files[0].name) : t("Bấm Sao lưu ngay", "Click Back up now")}
                </div>
              </div>
              <div className="proj-stat">
                <div className="proj-stat__head">
                  <span>{t("Tổng dung lượng", "Total size")}</span>
                  <Icon name="storage" size={15} />
                </div>
                <div className="proj-stat__val mono">
                  {fileSize(data.files.reduce((sum, file) => sum + file.size, 0))}
                </div>
                <div className="proj-stat__sub">{t("Dữ liệu & đính kèm đã mã hóa", "Encrypted DB & attachments")}</div>
              </div>
              <div className="proj-stat">
                <div className="proj-stat__head">
                  <span>{t("Nơi lưu thứ hai", "Secondary copy")}</span>
                  <Icon name="shield" size={15} />
                </div>
                <div className="pt-1">
                  <Status tone={data.second_copy ? "ok" : "warn"}>
                    {data.second_copy ? t("Đã cấu hình", "Configured") : t("Chưa cấu hình", "Not configured")}
                  </Status>
                </div>
                <div className="proj-stat__sub">
                  {data.second_copy
                    ? t("Đồng bộ bản sao dự phòng", "Offsite copy synced")
                    : t("Nên cất khóa & bản sao riêng", "Store key & copy offsite")}
                </div>
              </div>
            </div>

            {/* Action & Info Header */}
            <div className="cluster flex-none rounded-[10px] border border-border bg-subtle px-4 py-3">
              <div className="min-w-[240px] flex-1 text-[12.5px] text-muted">
                {t(
                  "Bản sao lưu gồm toàn bộ dữ liệu và file đính kèm, đã mã hóa. Muốn khôi phục cần file khóa, hãy cất khóa ở nơi khác máy chủ này.",
                  "Backups include all encrypted data and attachments. Restoring requires the key file—store it separately from this server.",
                )}
              </div>
              <ActionButton
                variant="primary"
                small
                action={async () => {
                  await api("POST", "/backups");
                  await backups.refetch();
                  toast(t("Đang sao lưu, danh sách tự cập nhật khi xong", "Backup started; the list will update automatically when done"));
                }}
              >
                <Icon name="save" size={13} />
                {t("Sao lưu ngay", "Back up now")}
              </ActionButton>
            </div>

            {data.files.length ? (
              <div className="table-scroll scroll-hover">
                <table className="table min-w-[640px]">
                  <thead>
                    <tr>
                      <th className="w-[180px]">{t("Thời điểm", "Time")}</th>
                      <th>{t("File sao lưu", "Backup file")}</th>
                      <th className="w-[150px]">{t("Loại", "Type")}</th>
                      <th className="w-[120px] !text-right">{t("Dung lượng", "Size")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.files.map((file) => (
                      <tr key={file.name}>
                        <th className="tabular-nums">{dateTime(file.at)}</th>
                        <td className="mono" title={file.name}>
                          {file.name}
                        </td>
                        <td>
                          <span className="tag">{backupKind(file.name)}</span>
                        </td>
                        <td className="mono !text-right tabular-nums">{fileSize(file.size)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title={t("Chưa có bản sao lưu nào", "No backups yet")}>{t('Bấm "Sao lưu ngay" để tạo bản đầu tiên.', 'Click "Back up now" to create the first backup.')}</Empty>
            )}
          </>
        ) : (
          <Empty title={t("Chưa bật sao lưu", "Backups not enabled")}>
            {t("Cài bằng deploy/setup.sh sẽ tự bật. Xem hướng dẫn trong docs/backup.md nếu bạn tự cấu hình.", "Installing with deploy/setup.sh enables backups automatically. See docs/backup.md for manual setup.")}
          </Empty>
        )
      }
    </Loaded>
  );
}

function AlertSettingsTab() {
  const t = useT();
  const query = useQuery({
    queryKey: ["alert-settings"],
    queryFn: () => api<AlertSettings>("GET", "/settings/alerts"),
  });
  const [form, setForm] = useState<AlertSettings>({
    enabled: false,
    warn_days: 30,
    smtp_enabled: false,
    smtp_host: "",
    smtp_port: 25,
    smtp_from: "",
    smtp_to: "",
    webhook_enabled: false,
    webhook_url: "",
    updated_at: null,
  });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [testResult, setTestResult] = useState<AlertTestResult | null>(null);

  useEffect(() => {
    if (query.data) setForm(query.data);
  }, [query.data]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setTestResult(null);
    try {
      const updated = await api<AlertSettings>("PUT", "/settings/alerts", {
        enabled: form.enabled,
        warn_days: Number(form.warn_days) || 30,
        smtp_enabled: form.smtp_enabled,
        smtp_host: form.smtp_host.trim(),
        smtp_port: Number(form.smtp_port) || 25,
        smtp_from: form.smtp_from.trim(),
        smtp_to: form.smtp_to.trim(),
        webhook_enabled: form.webhook_enabled,
        webhook_url: form.webhook_url.trim(),
      });
      setForm(updated);
      toast(t("Đã lưu cấu hình cảnh báo", "Alert settings saved"));
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api<AlertTestResult>("POST", "/settings/alerts/test");
      setTestResult(res);
      toast(res.message);
    } catch (err) {
      setError(err);
    } finally {
      setTesting(false);
    }
  };

  return (
    <Loaded query={query}>
      {() => (
        <form onSubmit={save} className="flex flex-col gap-4 pb-4">
          <ErrorMessage error={error} />
          {testResult && (
            <div className={`notice ${testResult.ok ? "" : "notice--error"}`}>
              <Status tone={testResult.ok ? "ok" : "error"}>{testResult.message}</Status>
            </div>
          )}

          {/* Status Summary Strip */}
          <div className="proj-stats">
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Thông báo nội bộ", "In-app bell")}</span>
                <Icon name="bell" size={15} />
              </div>
              <div className="pt-1">
                <Status tone="ok" live>{t("Luôn hoạt động", "Always active")}</Status>
              </div>
              <div className="proj-stat__sub">{t("Hoạt động cả mạng kín", "Works air-gapped")}</div>
            </div>
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>{t("Ngưỡng báo trước", "Warning window")}</span>
                <Icon name="warning" size={15} />
              </div>
              <div className="proj-stat__val mono">{form.warn_days} {t("ngày", "days")}</div>
              <div className="proj-stat__sub">{t("Trước khi SSL/Domain hết hạn", "Before SSL/Domain expiry")}</div>
            </div>
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>SMTP Relay</span>
                <Icon name="mail" size={15} />
              </div>
              <div className="pt-1">
                <Status tone={form.enabled && form.smtp_enabled ? "ok" : "off"}>
                  {form.enabled && form.smtp_enabled ? t("Đang bật", "Enabled") : t("Đang tắt", "Disabled")}
                </Status>
              </div>
              <div className="proj-stat__sub mono truncate">{form.smtp_host || t("Chưa cấu hình host", "No host set")}</div>
            </div>
            <div className="proj-stat">
              <div className="proj-stat__head">
                <span>Webhook</span>
                <Icon name="link" size={15} />
              </div>
              <div className="pt-1">
                <Status tone={form.enabled && form.webhook_enabled ? "ok" : "off"}>
                  {form.enabled && form.webhook_enabled ? t("Đang bật", "Enabled") : t("Đang tắt", "Disabled")}
                </Status>
              </div>
              <div className="proj-stat__sub mono truncate">{form.webhook_url ? t("Đã nhập URL", "URL set") : t("Chưa cấu hình URL", "No URL set")}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="profile-card">
              <div className="profile-card__head">
                <div>
                  <h2>{t("Cảnh báo trong ứng dụng & Ngưỡng báo hạn", "In-app Alerts & Threshold")}</h2>
                  <p>{t("Chuông thông báo trên thanh tiêu đề luôn hoạt động tự động ngay cả trong mạng kín hoàn toàn.", "The header notification bell always works offline in air-gapped networks.")}</p>
                </div>
              </div>
              <div className="profile-card__body flex flex-col gap-4">
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                  />
                  <span>{t("Bật kênh nội bộ cũ (độc lập với tab Email)", "Enable legacy channels (separate from Email)")}</span>
                </label>
                <div className="form-field max-w-[220px]">
                  <label htmlFor="warn-days">{t("Nhắc hạn email trước (ngày)", "Email reminder lead time (days)")}</label>
                  <input
                    id="warn-days"
                    type="number"
                    min={1}
                    max={180}
                    className="input mono"
                    value={form.warn_days}
                    onChange={(e) => setForm({ ...form, warn_days: Number(e.target.value) })}
                  />
                </div>
              </div>
            </section>

            <section className="profile-card">
              <div className="profile-card__head">
                <div>
                  <h2>{t("Webhook nội bộ", "Internal Webhook")}</h2>
                  <p>{t("Gửi JSON khi tên miền, SSL, bảo hành hoặc SLA lỗ hổng sắp đến hạn và đến hạn. Webhook cũng báo khi tên miền đang được giám sát gặp sự cố, hoạt động lại hoặc đổi chứng chỉ. Khi bật Webhook, nút kiểm tra gửi sự kiện thử đến URL đã lưu.", "Post JSON when domains, SSL certificates, warranties or vulnerability SLAs are due soon or due. It also reports when a monitored domain goes down, recovers or changes its certificate. With Webhook enabled, Test sends a test event to the saved URL.")}</p>
                </div>
              </div>
              <div className="profile-card__body flex flex-col gap-3">
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={form.webhook_enabled}
                    onChange={(e) => setForm({ ...form, webhook_enabled: e.target.checked })}
                  />
                  <span>{t("Kích hoạt Webhook nội bộ", "Enable internal webhook")}</span>
                </label>
                <div className="form-field">
                  <label htmlFor="webhook-url">Webhook URL</label>
                  <input
                    id="webhook-url"
                    className="input mono"
                    placeholder="http://10.20.10.50:8080/hooks/infraplot"
                    value={form.webhook_url}
                    onChange={(e) => setForm({ ...form, webhook_url: e.target.value })}
                  />
                </div>
              </div>
            </section>

            <section className="profile-card lg:col-span-2">
              <div className="profile-card__head">
                <div>
                  <h2>{t("SMTP Mail nội bộ (LAN)", "Internal SMTP Relay (LAN)")}</h2>
                  <p>{t("Cấu hình relay cũ chỉ kiểm tra kết nối. Dùng tab Email để tạo hộp thư gửi thông báo.", "Legacy relay settings only test connectivity. Set up a sender under Email.")}</p>
                </div>
              </div>
              <div className="profile-card__body flex flex-col gap-4">
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={form.smtp_enabled}
                    onChange={(e) => setForm({ ...form, smtp_enabled: e.target.checked })}
                  />
                  <span>{t("Kích hoạt SMTP Mail nội bộ", "Enable internal SMTP")}</span>
                </label>
                <div className="form-grid">
                  <div className="form-field">
                    <label htmlFor="smtp-host">SMTP Host</label>
                    <input
                      id="smtp-host"
                      className="input mono"
                      placeholder="mail.internal.local"
                      value={form.smtp_host}
                      onChange={(e) => setForm({ ...form, smtp_host: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="smtp-port">Port</label>
                    <input
                      id="smtp-port"
                      type="number"
                      min={1}
                      max={65535}
                      className="input mono"
                      value={form.smtp_port}
                      onChange={(e) => setForm({ ...form, smtp_port: Number(e.target.value) })}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="smtp-from">{t("Email gửi đi (From)", "From address")}</label>
                    <input
                      id="smtp-from"
                      className="input"
                      placeholder="infraplot@company.local"
                      value={form.smtp_from}
                      onChange={(e) => setForm({ ...form, smtp_from: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="smtp-to">{t("Email nhận cảnh báo (To)", "Recipients (comma-separated)")}</label>
                    <input
                      id="smtp-to"
                      className="input"
                      placeholder="it-ops@company.local, infra@company.local"
                      value={form.smtp_to}
                      onChange={(e) => setForm({ ...form, smtp_to: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            </section>
          </div>

          <div className="cluster">
            <Button type="submit" variant="primary" disabled={saving}>
              <Icon name="save" size={14} />
              {saving ? t("Đang lưu…", "Saving…") : t("Lưu cấu hình", "Save settings")}
            </Button>
            <Button type="button" disabled={testing} onClick={() => void runTest()}>
              <Icon name="activity" size={14} />
              {testing ? t("Đang kiểm tra…", "Testing…") : t("Kiểm tra cấu hình đã lưu", "Test saved settings")}
            </Button>
          </div>
        </form>
      )}
    </Loaded>
  );
}

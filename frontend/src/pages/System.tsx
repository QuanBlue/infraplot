import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/client";
import { useBackups } from "../api/queries";
import type { AlertSettings, AlertTestResult, AppAppearance, AuditEntry, AuditPage } from "../api/types";
import { Icon, Logo } from "../components/Icon";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, ErrorMessage, Loaded, Pagination, Panel, SortTh, Status, Tabs, usePagination, useSort } from "../components/ui";
import { THEME_PRESETS, applyAppearance, getAppearance, subscribeAppearance } from "../lib/appearance";
import { describe } from "../lib/changes";
import { dateTime, dateTimeFull, fileSize, matches, number } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { entityLabels } from "../lib/labels";
import { Select } from "./Servers";

export function System() {
  const t = useT();
  const [tab, setTab] = useState<"audit" | "backups" | "appearance" | "alerts">("audit");
  const subtitle = {
    audit: t("Theo dõi mọi thao tác thay đổi trên toàn hệ thống theo thời gian thực.", "Track every administrative and infrastructure change across the platform."),
    backups: t("Quản lý lịch sao lưu mã hóa tự động, sao lưu thủ công và trạng thái bản sao dự phòng.", "Manage encrypted automated backups, manual snapshots, and offsite redundancy."),
    appearance: t("Tùy chỉnh màu chủ đề và biểu tượng thương hiệu đồng bộ trên toàn ứng dụng.", "Customize the theme accent color and brand icon consistently across the workspace."),
    alerts: t("Cấu hình ngưỡng cảnh báo hết hạn và kênh gửi thông báo nội bộ qua LAN.", "Configure expiry thresholds and internal LAN notification channels."),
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
          ["alerts", t("Cảnh báo", "Alerts")],
        ]}
      />
      <div key={tab} className={`swap flex min-h-0 flex-1 flex-col gap-4 ${tab === "appearance" || tab === "alerts" ? "scroll-hover overflow-y-auto pr-1" : ""}`}>
        {tab === "audit" ? <Audit /> : tab === "backups" ? <Backups /> : tab === "appearance" ? <AppearanceSettings /> : <AlertSettingsTab />}
      </div>
    </Panel>
  );
}

function AppearanceSettings() {
  const t = useT();
  const current = useSyncExternalStore(subscribeAppearance, getAppearance);
  const [customHex, setCustomHex] = useState(current.theme_color.startsWith("#") ? current.theme_color : "#4f46e5");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const presetLabel = (id: string, fallback: string) =>
    ({
      monochrome: t("Đơn sắc", "Monochrome"),
      indigo: t("Chàm", "Indigo"),
      cobalt: t("Xanh dương", "Cobalt"),
      emerald: t("Xanh ngọc", "Emerald"),
      rose: t("Đỏ hồng", "Rose"),
      amber: t("Hổ phách", "Amber"),
    })[id] ?? fallback;

  const pickColor = async (color: string) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<AppAppearance>("PATCH", "/settings/appearance", { theme_color: color });
      applyAppearance(updated);
      toast(t("Đã cập nhật màu chủ đề ứng dụng", "Application theme color updated"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Không lưu được màu chủ đề.", "Failed to save theme color."));
    } finally {
      setBusy(false);
    }
  };

  const uploadIcon = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 1024 * 1024) {
      setError(t("Icon ứng dụng tối đa 1 MB.", "Application icon must be at most 1 MB."));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/settings/icon", { method: "PUT", credentials: "same-origin", body: file });
      if (!res.ok) throw new Error(t("Chỉ hỗ trợ ảnh PNG, SVG, JPG hoặc WebP (tối đa 1 MB).", "Only PNG, SVG, JPG, or WebP images (up to 1 MB) are supported."));
      const updated = (await res.json()) as AppAppearance;
      applyAppearance(updated);
      toast(t("Đã cập nhật icon ứng dụng", "Application icon updated"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Không tải được icon.", "Failed to upload icon."));
    } finally {
      setBusy(false);
    }
  };

  const resetIcon = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<AppAppearance>("DELETE", "/settings/icon");
      applyAppearance(updated);
      toast(t("Đã khôi phục icon mặc định", "Default icon restored"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Không khôi phục được icon.", "Failed to restore default icon."));
    } finally {
      setBusy(false);
    }
  };

  const activePreset = THEME_PRESETS.find((p) => p.id === current.theme_color);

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
                  "Áp dụng đồng bộ cho nút hành động chính, thẻ đang chọn, đường viền focus và biểu tượng trên toàn hệ thống.",
                  "Applied consistently to primary buttons, active tabs, focus rings, and accents across the entire app.",
                )}
              </p>
            </div>
            <span className="tag mono">
              {activePreset ? presetLabel(activePreset.id, activePreset.label) : current.theme_color}
            </span>
          </div>
          <div className="profile-card__body !gap-4">
            <div className="appear-swatches" role="radiogroup" aria-label={t("Chọn màu chủ đề", "Select theme color")}>
              {THEME_PRESETS.map((preset) => {
                const active = current.theme_color === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    className={`appear-swatch ${active ? "is-active" : ""}`}
                    onClick={() => void pickColor(preset.id)}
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
                    value={customHex}
                    onChange={(event) => setCustomHex(event.target.value)}
                    className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                  />
                  <input
                    type="text"
                    value={customHex}
                    maxLength={7}
                    aria-label={t("Mã màu hex", "Hex color code")}
                    onChange={(event) => setCustomHex(event.target.value)}
                    className="mono w-[70px] border-0 bg-transparent text-[12.5px] text-text outline-none"
                  />
                </label>
              </div>
              <Button small disabled={busy || !/^#[0-9a-fA-F]{6}$/.test(customHex)} onClick={() => void pickColor(customHex)}>
                {t("Áp dụng màu này", "Apply custom color")}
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
            {current.icon_version > 0 && (
              <Button small variant="quiet" disabled={busy} onClick={() => void resetIcon()}>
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
                void uploadIcon(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-16 w-16 flex-none items-center justify-center rounded-[12px] border border-border bg-subtle">
                <Logo size={36} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-text">{t("Tải lên biểu tượng tùy chỉnh", "Upload custom brand icon")}</div>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  {t("Hỗ trợ PNG, SVG, JPG hoặc WebP vuông, dung lượng tối đa 1 MB.", "Square PNG, SVG, JPG, or WebP up to 1 MB.")}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Button small disabled={busy} onClick={() => fileRef.current?.click()}>
                    <Icon name="upload" size={13} />
                    {t("Tải icon mới", "Upload icon")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Right Column: Live Theme Preview */}
      <aside className="profile-card self-start">
        <div className="profile-card__head">
          <div>
            <h2>{t("Xem trước trực tiếp", "Live preview")}</h2>
            <p>{t("Mô phỏng hiển thị thực tế khi áp dụng màu chủ đề và icon hiện tại.", "Preview how the active theme color and icon appear across the app.")}</p>
          </div>
        </div>
        <div className="profile-card__body !gap-4">
          <div className="appear-preview-box">
            <div className="appear-preview-tabbar">
              <span className="appear-preview-tab">
                <Logo size={14} />
                <span>InfraPlot</span>
              </span>
            </div>
            <div className="appear-preview-body">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Logo size={20} />
                  <span className="font-semibold text-text">InfraPlot</span>
                  <span className="proj-code-badge">PROD</span>
                </div>
                <span className="btn btn--primary !h-7 !px-2.5 !text-[12px] pointer-events-none">
                  <Icon name="plus" size={12} />
                  {t("Thêm server", "Add server")}
                </span>
              </div>
              <div className="mt-3 flex gap-4 border-b border-border text-[12px]">
                <span className="border-b-2 border-accent pb-1.5 font-semibold text-accent">{t("Tổng quan", "Overview")}</span>
                <span className="pb-1.5 text-muted">{t("Cài đặt", "Settings")}</span>
              </div>
              <div className="mt-3 flex flex-col gap-2">
                <div className="flex items-center justify-between rounded-[7px] border border-border bg-subtle/50 px-2.5 py-2 text-[12px]">
                  <span className="flex items-center gap-2 font-medium">
                    <Icon name="server" size={13} className="text-accent" />
                    app-prod-01
                  </span>
                  <span className="mono text-muted">10.20.20.108</span>
                  <Status tone="ok">{t("Đang chạy", "Active")}</Status>
                </div>
                <div className="flex items-center justify-between rounded-[7px] border border-border px-2.5 py-2 text-[12px]">
                  <span className="flex items-center gap-2 font-medium">
                    <Icon name="database" size={13} className="text-muted" />
                    db-prod-01
                  </span>
                  <span className="mono text-muted">10.20.31.107</span>
                  <Status tone="ok">{t("Đang chạy", "Active")}</Status>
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
  const entityLabel = (entity: string) => {
    const name = entities[entity];
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : entity;
  };
  const actorName = (entry: AuditEntry) => (entry.actor_email === "system" ? t("Hệ thống", "System") : entry.actor_email.split("@")[0]);
  const [entity, setEntity] = useState("");
  const [query, setQuery] = useState("");
  const audit = useInfiniteQuery({
    queryKey: ["audit", entity],
    queryFn: ({ pageParam }) => {
      const queryParams = new URLSearchParams();
      if (pageParam) queryParams.set("before", String(pageParam));
      if (entity) queryParams.set("entity", entity);
      return api<AuditPage>("GET", `/audit?${queryParams}`);
    },
    initialPageParam: 0,
    getNextPageParam: (page) => page.next,
  });
  const all = audit.data?.pages.flatMap((page) => page.entries) ?? [];
  const entries = all.filter((entry) => matches(query, entry.actor_email, entityLabel(entry.entity), describe(entry, lang)));
  const { sorted, sort, toggle: toggleSort } = useSort(
    entries,
    (entry, key: "at" | "actor" | "entity" | "detail") => {
      switch (key) {
        case "at":
          return entry.at;
        case "actor":
          return actorName(entry);
        case "entity":
          return entityLabel(entry.entity);
        case "detail":
          return describe(entry, lang);
      }
    },
  );
  const paged = usePagination(sorted, 25);

  return (
    <>
      <div className="cluster flex-none">
        <input
          className="input !w-[280px]"
          type="search"
          aria-label={t("Lọc nhật ký", "Filter audit log")}
          placeholder={t("Lọc người thực hiện, chi tiết", "Filter by actor or details")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            paged.setPage(0);
          }}
        />
        <Select
          label={t("Mọi loại", "All types")}
          value={entity}
          onChange={(value) => {
            setEntity(value);
            paged.setPage(0);
          }}
          options={Object.entries(entities)
            .filter(([, name]) => name)
            .map(([key, name]) => [key, name.charAt(0).toUpperCase() + name.slice(1)] as const)}
        />
        {(query || entity) && (
          <button type="button" className="link" onClick={() => (setQuery(""), setEntity(""), paged.setPage(0))}>
            {t("Xóa bộ lọc", "Clear filters")}
          </button>
        )}
        <div className="flex-1" />
        <span className="tag inline-flex items-center gap-1.5 text-muted">
          <Icon name="lock" size={12} />
          {t("Chỉ đọc · Bất biến", "Read-only · Immutable")}
        </span>
      </div>
      <Loaded query={audit}>
        {() => {
          if (!entries.length) {
            return query || entity ? (
              <Empty title={t("Không có dòng nhật ký nào khớp", "No matching audit entries")}>
                <Button onClick={() => (setQuery(""), setEntity(""))}>{t("Xóa bộ lọc", "Clear filters")}</Button>
              </Empty>
            ) : (
              <Empty title={t("Chưa có nhật ký nào", "No audit entries yet")} />
            );
          }
          return (
            <>
              <div className="table-scroll scroll-hover">
                <table className="table table--wrap min-w-[680px]">
                  <thead>
                    <tr>
                      <SortTh col="at" sort={sort} onSort={toggleSort} className="w-[178px]">{t("Thời điểm", "Time")}</SortTh>
                      <SortTh col="actor" sort={sort} onSort={toggleSort} className="w-[180px]">{t("Người thực hiện", "Actor")}</SortTh>
                      <SortTh col="entity" sort={sort} onSort={toggleSort} className="w-[140px]">{t("Đối tượng", "Entity")}</SortTh>
                      <SortTh col="detail" sort={sort} onSort={toggleSort}>{t("Chi tiết", "Details")}</SortTh>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.items.map((entry) => (
                      <tr key={entry.id}>
                        <td className="mono whitespace-nowrap text-[12.5px] text-muted tabular-nums">
                          <time dateTime={entry.at}>{dateTimeFull(entry.at)}</time>
                        </td>
                        <th title={entry.actor_email}>{actorName(entry)}</th>
                        <td>
                          <span className="tag">{entityLabel(entry.entity)}</span>
                        </td>
                        <td>{describe(entry, lang)}</td>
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
                unit={t("dòng", "entries")}
                extra={
                  audit.hasNextPage && (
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
    <Loaded query={backups}>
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
            <div className="cluster flex-none rounded-[10px] border border-border bg-subtle/40 px-4 py-3">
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
              <div className="proj-stat__sub mono truncate">{form.webhook_url || t("Chưa cấu hình URL", "No URL set")}</div>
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
                  <span>{t("Bật gửi cảnh báo ra kênh nội bộ (SMTP / Webhook)", "Enable outbound internal alerts (SMTP / Webhook)")}</span>
                </label>
                <div className="form-field max-w-[220px]">
                  <label htmlFor="warn-days">{t("Báo trước khi hết hạn (ngày)", "Warn before expiry (days)")}</label>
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
                  <p>{t("Gửi JSON cảnh báo tới máy chủ chat/webhook chạy trong mạng LAN công ty.", "Post JSON alerts to an internal LAN webhook receiver.")}</p>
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
                  <p>{t("Tùy chọn gửi email tổng hợp qua máy chủ SMTP nội bộ của doanh nghiệp (không cần internet).", "Optionally send summary emails via your internal corporate SMTP relay.")}</p>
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
              {testing ? t("Đang kiểm tra…", "Testing…") : t("Kiểm tra kết nối", "Test connection")}
            </Button>
          </div>
        </form>
      )}
    </Loaded>
  );
}

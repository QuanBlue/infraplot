import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { WikiHubSettings as SettingsData, WikiHubTestResult } from "../api/types";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { toast } from "./toast";
import { Button, ErrorMessage, Loaded, Status } from "./ui";

export function WikiHubSettingsTab() {
  const t = useT();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["wikihub-settings"],
    queryFn: () => api<SettingsData>("GET", "/settings/wikihub"),
  });

  const [enabled, setEnabled] = useState(false);
  const [publicUrl, setPublicUrl] = useState("");
  const [apiUrl, setApiUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [testResult, setTestResult] = useState<WikiHubTestResult | null>(null);

  useEffect(() => {
    if (!query.data) return;
    setEnabled(query.data.enabled);
    setPublicUrl(query.data.public_url);
    setApiUrl(query.data.api_url);
    setApiToken("");
    setClearToken(false);
  }, [query.data]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const updated = await api<SettingsData>("PUT", "/settings/wikihub", {
        enabled,
        public_url: publicUrl.trim(),
        api_url: apiUrl.trim(),
        api_token: apiToken.trim() || undefined,
        clear_token: clearToken,
      });
      client.setQueryData(["wikihub-settings"], updated);
      await client.invalidateQueries({ queryKey: ["wikihub-status"] });
      setApiToken("");
      setClearToken(false);
      toast(t("Đã lưu cấu hình WikiHub", "WikiHub settings saved"));
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const res = await api<WikiHubTestResult>("POST", "/settings/wikihub/test", {
        public_url: publicUrl.trim() || undefined,
        api_url: apiUrl.trim() || undefined,
        api_token: apiToken.trim() || undefined,
      });
      setTestResult(res);
      await client.invalidateQueries({ queryKey: ["wikihub-settings"] });
      await client.invalidateQueries({ queryKey: ["wikihub-status"] });
      toast(res.message);
    } catch (err) {
      setError(err);
    } finally {
      setTesting(false);
    }
  };

  return (
    <Loaded query={query}>
      {(settings) => (
        <div className="flex flex-col gap-4">
          <section className="profile-card flex-none">
            <div className="profile-card__head">
              <div>
                <h2>{t("Kết nối WikiHub", "WikiHub Integration")}</h2>
                <p>
                  {t(
                    "Kết nối tới WikiHub bằng Integration API Token (whk_...) để duyệt cây trang, xem trước tài liệu và tạo trang mới trực tiếp từ từng dự án InfraPlot.",
                    "Connect to WikiHub using an Integration API Token (whk_...) to browse spaces, preview pages, and create runbooks from InfraPlot projects.",
                  )}
                </p>
              </div>
              {settings.enabled && settings.has_token ? (
                <Status tone="ok" live>
                  {settings.can_write ? t("Đã kết nối (Đọc & Ghi)", "Connected (Read & Write)") : t("Đã kết nối (Chỉ đọc)", "Connected (Read-only)")}
                </Status>
              ) : (
                <Status tone="off">{t("Chưa bật", "Disabled")}</Status>
              )}
            </div>

            <form className="profile-card__body gap-4" onSubmit={(e) => void save(e)}>
              <ErrorMessage error={error} />

              <label className="flex cursor-pointer items-center gap-2.5 text-[13.5px] font-medium">
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                <span>{t("Bật tích hợp WikiHub trên toàn hệ thống", "Enable WikiHub integration globally")}</span>
              </label>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="form-field">
                  <label htmlFor="wh-public-url">
                    {t("Public URL (Mở trên trình duyệt)", "Public URL (Browser links)")}
                    {enabled && <span className="text-error"> *</span>}
                  </label>
                  <input
                    id="wh-public-url"
                    className="input mono"
                    type="url"
                    value={publicUrl}
                    onChange={(e) => setPublicUrl(e.target.value)}
                    placeholder="https://wiki.company.local"
                    required={enabled}
                  />
                  <span className="text-[11.5px] text-muted">
                    {t("Dùng cho nút 'Mở / Chỉnh sửa trên WikiHub'.", "Used for 'Open / Edit in WikiHub' browser links.")}
                  </span>
                </div>

                <div className="form-field">
                  <label htmlFor="wh-api-url">
                    {t("Internal API URL (Tùy chọn cho Docker / LAN)", "Internal API URL (Optional for Docker / LAN)")}
                  </label>
                  <input
                    id="wh-api-url"
                    className="input mono"
                    type="url"
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                    placeholder="http://wikihub-backend:8000"
                  />
                  <span className="text-[11.5px] text-muted">
                    {t("Nếu bỏ trống, InfraPlot sẽ gọi API qua Public URL.", "Leave blank to call the API via Public URL.")}
                  </span>
                </div>
              </div>

              <div className="form-field">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="wh-token">
                    {t("Integration API Token (tạo trong WikiHub → Admin → API Tokens)", "Integration API Token (created in WikiHub → Admin → API Tokens)")}
                  </label>
                  {settings.has_token && !clearToken && (
                    <span className="tag !border-ok/35 !text-ok">
                      <Icon name="lock" size={11} />
                      {t("Đã lưu token (mã hóa AES-256-GCM)", "Token stored (AES-256-GCM encrypted)")}
                    </span>
                  )}
                </div>
                <input
                  id="wh-token"
                  className="input mono"
                  type="password"
                  autoComplete="new-password"
                  value={apiToken}
                  onChange={(e) => {
                    setApiToken(e.target.value);
                    if (e.target.value) setClearToken(false);
                  }}
                  placeholder={
                    settings.has_token && !clearToken
                      ? t("Để trống để giữ nguyên token hiện tại…", "Leave blank to keep current token…")
                      : "whk_..."
                  }
                />
                {settings.has_token && (
                  <label className="mt-1 inline-flex cursor-pointer items-center gap-2 text-[12px] text-muted">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={clearToken}
                      onChange={(e) => {
                        setClearToken(e.target.checked);
                        if (e.target.checked) setApiToken("");
                      }}
                    />
                    <span>{t("Xóa token đã lưu", "Clear stored token")}</span>
                  </label>
                )}
              </div>

              <div className="cluster pt-1">
                <Button type="submit" variant="primary" disabled={saving}>
                  <Icon name="save" size={14} />
                  {saving ? t("Đang lưu…", "Saving…") : t("Lưu cấu hình", "Save settings")}
                </Button>
                <Button type="button" disabled={testing || (!publicUrl.trim() && !apiUrl.trim())} onClick={() => void runTest()}>
                  <Icon name="check" size={14} />
                  {testing ? t("Đang kiểm tra…", "Testing…") : t("Kiểm tra kết nối", "Test connection")}
                </Button>
              </div>
            </form>
          </section>

          {testResult && (
            <section className="profile-card flex-none">
              <div className="profile-card__head">
                <div className="flex items-center gap-2">
                  <h2>{t("Kết quả kiểm tra kết nối", "Connection test result")}</h2>
                  <Status tone="ok">{testResult.can_write ? "Read + Write" : "Read-only"}</Status>
                </div>
                <span className="text-[12.5px] text-muted">{testResult.site_name}</span>
              </div>
              <div className="profile-card__body gap-2">
                <p className="text-[13px]">{testResult.message}</p>
                {testResult.spaces.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {testResult.spaces.map((space) => (
                      <span key={space.id} className="tag">
                        <span className="mono font-semibold">{space.key}</span> · {space.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </Loaded>
  );
}

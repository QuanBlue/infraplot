import type { DomainRow } from "../api/types";
import type { IconName } from "../components/Icon";
import { useT } from "./i18n";

export type Health = "down" | "pending" | "up" | "paused" | "off";
export function health(m: { enabled?: boolean | null; paused?: boolean | null; healthy?: boolean | null }): Health {
  if (!m.enabled) return "off";
  if (m.paused) return "paused";
  return m.healthy == null ? "pending" : m.healthy ? "up" : "down";
}

export function useReason() {
  const t = useT();
  const words = [t("Hoạt động", "Up"), t("Chứng chỉ hết hạn", "Certificate expired"), t("Chứng chỉ chưa hiệu lực", "Certificate not yet valid"),
    t("Chứng chỉ sai tên miền", "Hostname mismatch"), t("CA không tin cậy", "Untrusted issuer"),
    t("Lỗi kết nối", "Connection failed"), t("Quá thời gian chờ", "Timeout"), t("Lỗi DNS", "DNS failure"),
    t("Lỗi TLS", "TLS failure"), t("Địa chỉ bị chặn", "Blocked address"),
    t("Mã trả về ngoài khoảng chấp nhận", "Unexpected status"), t("Không thấy từ khóa", "Keyword missing"),
    t("Đăng nhập bị từ chối", "Sign-in rejected"), t("Chuyển hướng quá nhiều lần", "Too many redirects"),
    t("Phản hồi HTTP lỗi", "Invalid HTTP answer"), t("Đã dừng sau 3 lần bị từ chối", "Stopped after 3 rejections"),
    t("Trang đăng nhập chuyển sang địa chỉ khác, không gửi mật khẩu", "Sign-in moved to another address, password not sent"),
    t("Địa chỉ này là của Cloudflare, không phải server gốc", "This address belongs to Cloudflare, not to the origin server")];
  return (reason: number, status?: number | null, ok = false) =>
    ok && reason === 4 ? t("Hoạt động (đã chấp nhận CA)", "Up (issuer accepted)")
      : `${words[reason] ?? t("Lỗi", "Failed")}${status ? ` (HTTP ${status})` : ""}`;
}

export function healthIcon(state: Health, stopped = false): IconName {
  if (state === "down" && stopped) return "lock";
  return ({ up: "circleCheck", down: "circleX", pending: "clock", paused: "circlePause", off: "circlePause" } as const)[state];
}

export function expiryIcon(days: number, license = false): IconName {
  if (days < 0) return license ? "calendarX" : "shieldX";
  if (days <= 30) return license ? "calendarClock" : "shieldAlert";
  return license ? "calendarCheck" : "shieldCheck";
}

/** Visitors reach a proxy such as Cloudflare first, so the certificate they see is not the server's own. */
export const behindProxy = (item: DomainRow) => item.kind === "domain" && (item.proxied || item.zero_trust);

export function expiryDate(item: DomainRow) {
  return item.kind === "domain" ? item.cert_until ?? null : item.expires_on;
}

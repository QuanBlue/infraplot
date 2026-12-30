import type { AuditEntry } from "../api/types";
import { type Lang, getLang } from "./i18n";
import { actionLabels, entityLabels } from "./labels";

export const FIELDS_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: {
    name: "tên",
    code: "mã",
    vmid: "VMID",
    source_id: "nguồn",
    project_id: "dự án",
    owner_id: "owner",
    bo_id: "BO",
    role_id: "chức năng",
    location_id: "vị trí",
    environment: "môi trường",
    status: "trạng thái",
    os: "hệ điều hành",
    services: "Dịch vụ chạy",
    cpu: "CPU",
    ram_gb: "RAM",
    disk_gb: "ổ đĩa",
    access: "cách truy cập",
    note: "ghi chú",
    review_months: "chu kỳ rà soát",
    ips: "IP",
    elastic_ip: "Elastic IP",
    elastic_ip_id: "ID Elastic IP",
    ports: "port",
    depends_on: "phụ thuộc",
    description: "mô tả",
    archived: "lưu trữ",
    role: "vai trò",
    active: "hoạt động",
    permissions: "quyền",
    holder_id: "người giữ",
    email: "email",
    username: "tên đăng nhập",
    enabled: "bật",
    paused: "tạm dừng",
    interval_seconds: "chu kỳ kiểm tra",
    threshold: "số lần lỗi liên tiếp",
    port: "cổng",
    allow_untrusted: "chấp nhận CA không tin cậy",
    check_type: "kiểu kiểm tra",
    web: "điều kiện kiểm tra",
    not_applicable: "mục không áp dụng",
    reason: "lý do",
  },
  en: {
    name: "name",
    code: "code",
    vmid: "VMID",
    source_id: "source",
    project_id: "project",
    owner_id: "owner",
    bo_id: "BO",
    role_id: "role",
    location_id: "location",
    environment: "environment",
    status: "status",
    os: "OS",
    services: "Running services",
    cpu: "CPU",
    ram_gb: "RAM",
    disk_gb: "disk",
    access: "access",
    note: "note",
    review_months: "review cycle",
    ips: "IPs",
    elastic_ip: "Elastic IP",
    elastic_ip_id: "Elastic IP ID",
    ports: "ports",
    depends_on: "dependencies",
    description: "description",
    archived: "archived",
    role: "role",
    active: "active",
    permissions: "permissions",
    holder_id: "holder",
    email: "email",
    username: "username",
    enabled: "enabled",
    paused: "paused",
    interval_seconds: "check interval",
    threshold: "consecutive failures",
    port: "port",
    allow_untrusted: "accept untrusted issuer",
    check_type: "check type",
    web: "check conditions",
    not_applicable: "not applicable",
    reason: "reason",
  },
};

const IGNORED = ["version", "updated_at", "created_at", "id", "reviewed_at"];

export function auditFieldLabel(field: string, lang: Lang) {
  return FIELDS_BY_LANG[lang][field] ?? field;
}

type Values = Record<string, unknown>;
const isValues = (value: unknown): value is Values => typeof value === "object" && value !== null;

/** What an entry of the history says after the person's name. */
export function describe(entry: AuditEntry, lang: Lang = getLang()) {
  const actions = actionLabels(lang);
  const entities = entityLabels(lang);
  const { before, after } = entry.detail;
  const now: Values = isValues(after) ? after : entry.detail;
  const inner = isValues(now.server) ? now.server : now;
  const name = [inner.name, inner.tag, inner.code, inner.email, inner.address, inner.cidr, inner.label].find(
    (value) => typeof value === "string" && value,
  );
  const changed =
    isValues(before) && isValues(after)
      ? Object.keys(after)
          .filter((key) => !IGNORED.includes(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key]))
          .map((key) => auditFieldLabel(key, lang))
      : [];
  const action = actions[entry.action] ?? entry.action;
  const self = ["login", "change_password", "export", "rotate_key"].includes(entry.action) || entry.action.endsWith("_two_factor");
  const target = self && entry.action !== "reset_two_factor" ? "" : ` ${entities[entry.entity] ?? entry.entity} ${name ?? ""}`;
  return `${action}${target.trimEnd()}${changed.length ? `: ${changed.join(", ")}` : ""}`.trim();
}

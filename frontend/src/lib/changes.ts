import type { AuditEntry } from "../api/types";
import { ACTIONS, ENTITIES } from "./labels";

const FIELDS: Record<string, string> = {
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
  cpu: "CPU",
  ram_gb: "RAM",
  disk_gb: "ổ đĩa",
  access: "cách truy cập",
  note: "ghi chú",
  review_months: "chu kỳ rà soát",
  ips: "IP",
  ports: "port",
  depends_on: "phụ thuộc",
  description: "mô tả",
  archived: "lưu trữ",
  role: "vai trò",
  active: "hoạt động",
  permissions: "quyền",
  holder_id: "người giữ",
  email: "email",
};
const IGNORED = ["version", "updated_at", "created_at", "id", "reviewed_at"];

type Values = Record<string, unknown>;
const isValues = (value: unknown): value is Values => typeof value === "object" && value !== null;

/** What an entry of the history says after the person's name. */
export function describe(entry: AuditEntry) {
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
          .map((key) => FIELDS[key] ?? key)
      : [];
  const action = ACTIONS[entry.action] ?? entry.action;
  const self = ["login", "change_password", "export", "rotate_key"].includes(entry.action) || entry.action.endsWith("_two_factor");
  const target = self && entry.action !== "reset_two_factor" ? "" : ` ${ENTITIES[entry.entity] ?? entry.entity} ${name ?? ""}`;
  return `${action}${target.trimEnd()}${changed.length ? `: ${changed.join(", ")}` : ""}`.trim();
}

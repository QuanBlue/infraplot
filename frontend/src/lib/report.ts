/** The same names and rules the server uses when it builds a report file. */
import type { Dataset, Filter, ReportDefinition } from "../api/types";
import { ASSET_STATUS, ENVIRONMENTS, ISSUES, SERVER_STATUS } from "./labels";

export const DATASETS: Record<Dataset, string> = {
  servers: "Server",
  ips: "IP",
  assets: "PC và thiết bị",
  issues: "Việc cần xử lý",
};

const USED_BY: Record<string, string> = { server: "Server", asset: "Thiết bị", reserved: "Giữ chỗ" };
const names = (values: Record<string, [string, unknown]>) => Object.entries(values).map(([key, [name]]) => [key, name] as [string, string]);
const LABELS: Record<string, Record<string, string>> = {
  environment: ENVIRONMENTS,
  status: Object.fromEntries([...names(SERVER_STATUS), ...names(ASSET_STATUS)]),
  issue: ISSUES,
  entity: USED_BY,
  used_by: USED_BY,
};

/** Columns with fixed values get a list instead of a text box. */
export const REPORT_CHOICES: Record<string, [string, string][]> = {
  "servers.environment": Object.entries(ENVIRONMENTS),
  "servers.status": names(SERVER_STATUS),
  "assets.status": names(ASSET_STATUS),
  "ips.used_by": Object.entries(USED_BY),
  "issues.issue": Object.entries(ISSUES),
};

export function show(field: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Có" : "";
  if (typeof value !== "string") return String(value);
  if (field === "reviewed_at" || field === "review_due") return value.slice(0, 10);
  return LABELS[field]?.[value] ?? value;
}

export function keep(filter: Filter, row: Record<string, unknown>) {
  const shown = show(filter.field, row[filter.field]).toLowerCase();
  const raw = typeof row[filter.field] === "string" ? String(row[filter.field]).toLowerCase() : "";
  const wanted = filter.value.trim().toLowerCase();
  switch (filter.operator) {
    case "is":
      return shown === wanted || raw === wanted;
    case "is_not":
      return shown !== wanted && raw !== wanted;
    case "contains":
      return shown.includes(wanted);
    case "empty":
      return !shown;
    case "not_empty":
      return !!shown;
  }
}

const report = (dataset: Dataset, columns: [string, string][], filters: Filter[] = [], split_by: string | null = null): ReportDefinition => ({
  dataset,
  columns: columns.map(([field, title]) => ({ field, title })),
  filters,
  split_by,
});

export const PRESETS: { name: string; definition: ReportDefinition }[] = [
  {
    name: "Server theo dự án",
    definition: report("servers", [
      ["project_name", "Dự án"],
      ["name", "Server"],
      ["primary_ip", "IP"],
      ["role", "Chức năng"],
      ["owner", "Owner"],
      ["bo", "BO"],
      ["status", "Trạng thái"],
    ]),
  },
  {
    name: "Server Production",
    definition: report(
      "servers",
      [
        ["name", "Server"],
        ["primary_ip", "IP"],
        ["vmid", "VMID"],
        ["project_name", "Dự án"],
        ["ports", "Port"],
        ["owner", "Owner"],
      ],
      [{ field: "environment", operator: "is", value: "production" }],
    ),
  },
  {
    name: "Việc cần xử lý",
    definition: report("issues", [
      ["issue", "Vấn đề"],
      ["name", "Tên"],
      ["project", "Dự án"],
      ["owner", "Phụ trách"],
      ["detail", "Chi tiết"],
    ]),
  },
  {
    name: "IP đang dùng",
    definition: report("ips", [
      ["prefix", "Dải IP"],
      ["address", "IP"],
      ["server", "Server"],
      ["asset", "Thiết bị"],
      ["project", "Dự án"],
      ["note", "Ghi chú"],
    ]),
  },
  {
    name: "Thiết bị theo người giữ",
    definition: report("assets", [
      ["holder", "Người giữ"],
      ["department", "Phòng ban"],
      ["tag", "Mã tài sản"],
      ["type", "Loại"],
      ["model", "Model"],
      ["serial", "Serial"],
      ["warranty_until", "Bảo hành đến"],
    ]),
  },
];

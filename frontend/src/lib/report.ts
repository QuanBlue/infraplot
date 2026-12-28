/** The same names and rules the server uses when it builds a report file. */
import type { Dataset, Filter, ReportDefinition } from "../api/types";
import { type Lang, getLang } from "./i18n";
import { ENVIRONMENTS, assetStatuses, issueLabels, serverStatuses, vulnSeverities, vulnSources, vulnStatuses } from "./labels";

const DATASETS_BY_LANG: Record<Lang, Record<Dataset, string>> = {
  vi: {
    servers: "Server",
    ips: "IP",
    assets: "PC và thiết bị",
    issues: "Việc cần xử lý",
    vulnerabilities: "Lỗ hổng ATTT",
  },
  en: {
    servers: "Servers",
    ips: "IPs",
    assets: "PCs & devices",
    issues: "Issues",
    vulnerabilities: "Vulnerabilities",
  },
};

export const datasetLabels = (lang: Lang = getLang()) => DATASETS_BY_LANG[lang];
export const DATASETS = DATASETS_BY_LANG.vi;

const USED_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: { server: "Server", asset: "Thiết bị", domain: "Tên miền / SSL", vulnerability: "Lỗ hổng ATTT", reserved: "Giữ chỗ" },
  en: { server: "Server", asset: "Device", domain: "Domain / SSL", vulnerability: "Vulnerability", reserved: "Reserved" },
};

const names = (values: Record<string, [string, unknown]>) => Object.entries(values).map(([key, [name]]) => [key, name] as [string, string]);

function labelsFor(lang: Lang): Record<string, Record<string, string>> {
  const usedBy = USED_BY_LANG[lang];
  return {
    environment: ENVIRONMENTS,
    status: Object.fromEntries([...names(serverStatuses(lang)), ...names(assetStatuses(lang)), ...names(vulnStatuses(lang))]),
    severity: Object.fromEntries(names(vulnSeverities(lang))),
    source: vulnSources(lang),
    issue: issueLabels(lang),
    entity: usedBy,
    used_by: usedBy,
  };
}

/** Columns with fixed values get a list instead of a text box. */
export function reportChoices(lang: Lang = getLang()): Record<string, [string, string][]> {
  return {
    "servers.environment": Object.entries(ENVIRONMENTS),
    "servers.status": names(serverStatuses(lang)),
    "assets.status": names(assetStatuses(lang)),
    "ips.used_by": Object.entries(USED_BY_LANG[lang]),
    "issues.issue": Object.entries(issueLabels(lang)),
    "vulnerabilities.severity": names(vulnSeverities(lang)),
    "vulnerabilities.status": names(vulnStatuses(lang)),
    "vulnerabilities.source": Object.entries(vulnSources(lang)),
  };
}

export const REPORT_CHOICES = reportChoices("vi");

export function show(field: string, value: unknown, lang: Lang = getLang()): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? (lang === "en" ? "Yes" : "Có") : "";
  if (typeof value !== "string") return String(value);
  if (field === "reviewed_at" || field === "review_due") return value.slice(0, 10);
  return labelsFor(lang)[field]?.[value] ?? value;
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

export function reportPresets(lang: Lang = getLang()): { name: string; definition: ReportDefinition }[] {
  const t = (vi: string, en: string) => (lang === "en" ? en : vi);
  return [
    {
      name: t("Server theo dự án", "Servers by project"),
      definition: report("servers", [
        ["project_name", t("Dự án", "Project")],
        ["name", "Server"],
        ["primary_ip", "IP"],
        ["role", t("Chức năng", "Role")],
        ["owner", "Owner"],
        ["bo", "BO"],
        ["status", t("Trạng thái", "Status")],
      ]),
    },
    {
      name: t("Server Production", "Production servers"),
      definition: report(
        "servers",
        [
          ["name", "Server"],
          ["primary_ip", "IP"],
          ["vmid", "VMID"],
          ["project_name", t("Dự án", "Project")],
          ["ports", t("Port", "Ports")],
          ["owner", "Owner"],
        ],
        [{ field: "environment", operator: "is", value: "production" }],
      ),
    },
    {
      name: t("Việc cần xử lý", "Open issues"),
      definition: report("issues", [
        ["issue", t("Vấn đề", "Issue")],
        ["name", t("Tên", "Name")],
        ["project", t("Dự án", "Project")],
        ["owner", t("Phụ trách", "Owner")],
        ["detail", t("Chi tiết", "Detail")],
      ]),
    },
    {
      name: t("IP đang dùng", "IPs in use"),
      definition: report("ips", [
        ["prefix", t("Dải IP", "Prefix")],
        ["address", "IP"],
        ["server", "Server"],
        ["asset", t("Thiết bị", "Device")],
        ["project", t("Dự án", "Project")],
        ["note", t("Ghi chú", "Note")],
      ]),
    },
    {
      name: t("Thiết bị theo người giữ", "Devices by holder"),
      definition: report("assets", [
        ["holder", t("Người giữ", "Holder")],
        ["department", t("Phòng ban", "Department")],
        ["tag", t("Mã tài sản", "Asset tag")],
        ["type", t("Loại", "Type")],
        ["model", "Model"],
        ["serial", "Serial"],
        ["warranty_until", t("Bảo hành đến", "Warranty until")],
      ]),
    },
    {
      name: t("Lỗ hổng ATTT theo dự án", "Vulnerabilities by project"),
      definition: report("vulnerabilities", [
        ["code", t("Mã", "Code")],
        ["project", t("Dự án", "Project")],
        ["title", t("Tiêu đề", "Title")],
        ["severity", t("Mức độ", "Severity")],
        ["status", t("Trạng thái", "Status")],
        ["assignee_user_name", t("Người xử lý (User)", "Assignee (User)")],
        ["assignee_contact_name", t("Người xử lý (Danh bạ)", "Assignee (Contact)")],
        ["due_date", t("Hạn xử lý", "Due date")],
      ]),
    },
  ];
}

export const PRESETS = reportPresets("vi");

/** The same names and rules the server uses when it builds a report file. */
import type { Dataset, Filter, ReportDefinition } from "../api/types";
import { type Lang, getLang } from "./i18n";
import { ENVIRONMENTS, assetStatuses, issueLabels, serverStatuses, vulnSeverities, vulnSources, vulnStatuses } from "./labels";

const DATASETS_BY_LANG: Record<Lang, Record<Dataset, string>> = {
  vi: {
    projects: "Dự án",
    servers: "Server",
    server_services: "Dịch vụ chạy trên server",
    domains: "Tên miền, SSL & Bản quyền",
    firewall: "Firewall & NAT",
    ips: "IP",
    assets: "PC và thiết bị",
    contacts: "Danh bạ nhân sự",
    issues: "Việc cần xử lý",
    vulnerabilities: "Lỗ hổng ATTT",
  },
  en: {
    projects: "Projects",
    servers: "Servers",
    server_services: "Running server services",
    domains: "Domains, SSL & Licenses",
    firewall: "Firewall & NAT",
    ips: "IPs",
    assets: "PCs & devices",
    contacts: "Contacts directory",
    issues: "Issues",
    vulnerabilities: "Vulnerabilities",
  },
};

export const datasetLabels = (lang: Lang = getLang()) => DATASETS_BY_LANG[lang];
export const DATASETS = DATASETS_BY_LANG.vi;

const USED_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: { server: "Server", asset: "Thiết bị", contact: "Nhân sự", domain: "Tên miền / SSL", vulnerability: "Lỗ hổng ATTT", reserved: "Giữ chỗ" },
  en: { server: "Server", asset: "Device", contact: "Staff", domain: "Domain / SSL", vulnerability: "Vulnerability", reserved: "Reserved" },
};

const SERVICE_KINDS_LANG: Record<Lang, Record<string, string>> = {
  vi: {
    systemd: "Systemd",
    docker: "Docker",
    k8s: "Kubernetes",
    pm2: "PM2",
    supervisor: "Supervisor",
    web: "Web / Proxy",
    database: "Database",
    queue: "Queue / MQ",
    cache: "Cache",
    monitoring: "Giám sát",
    binary: "Binary / App",
    other: "Khác",
  },
  en: {
    systemd: "Systemd",
    docker: "Docker",
    k8s: "Kubernetes",
    pm2: "PM2",
    supervisor: "Supervisor",
    web: "Web / Proxy",
    database: "Database",
    queue: "Queue / MQ",
    cache: "Cache",
    monitoring: "Monitoring",
    binary: "Binary / App",
    other: "Other",
  },
};

const SERVICE_STATUSES_LANG: Record<Lang, Record<string, string>> = {
  vi: { running: "Đang chạy", stopped: "Đã dừng", degraded: "Cảnh báo" },
  en: { running: "Running", stopped: "Stopped", degraded: "Degraded" },
};

const DOMAIN_KINDS_LANG: Record<Lang, Record<string, string>> = {
  vi: { domain: "Tên miền", ssl: "Chứng chỉ SSL", license: "Bản quyền" },
  en: { domain: "Domain", ssl: "SSL Certificate", license: "License" },
};

const CONTACT_KINDS_LANG: Record<Lang, Record<string, string>> = {
  vi: { person: "Nhân sự", team: "Nhóm" },
  en: { person: "Person", team: "Team" },
};

const FIREWALL_DIRECTIONS_LANG: Record<Lang, Record<string, string>> = {
  vi: { inbound: "Vào (Inbound)", outbound: "Ra (Outbound)" },
  en: { inbound: "Inbound", outbound: "Outbound" },
};

const FIREWALL_ACTIONS_LANG: Record<Lang, Record<string, string>> = {
  vi: { allow: "Cho phép", deny: "Chặn" },
  en: { allow: "Allow", deny: "Deny" },
};

const FIREWALL_STATUSES_LANG: Record<Lang, Record<string, string>> = {
  vi: { active: "Đang bật", requested: "Đang yêu cầu", disabled: "Đã tắt" },
  en: { active: "Active", requested: "Requested", disabled: "Disabled" },
};

const names = (values: Record<string, [string, unknown]>) => Object.entries(values).map(([key, [name]]) => [key, name] as [string, string]);

function labelsFor(lang: Lang): Record<string, Record<string, string>> {
  const usedBy = USED_BY_LANG[lang];
  return {
    environment: ENVIRONMENTS,
    status: {
      ...FIREWALL_STATUSES_LANG[lang],
      ...SERVICE_STATUSES_LANG[lang],
      ...Object.fromEntries([...names(serverStatuses(lang)), ...names(assetStatuses(lang)), ...names(vulnStatuses(lang))]),
    },
    kind: {
      ...DOMAIN_KINDS_LANG[lang],
      ...CONTACT_KINDS_LANG[lang],
      ...SERVICE_KINDS_LANG[lang],
    },
    direction: FIREWALL_DIRECTIONS_LANG[lang],
    action: FIREWALL_ACTIONS_LANG[lang],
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
    "server_services.environment": Object.entries(ENVIRONMENTS),
    "server_services.kind": Object.entries(SERVICE_KINDS_LANG[lang]),
    "server_services.status": Object.entries(SERVICE_STATUSES_LANG[lang]),
    "domains.kind": Object.entries(DOMAIN_KINDS_LANG[lang]),
    "firewall.direction": Object.entries(FIREWALL_DIRECTIONS_LANG[lang]),
    "firewall.action": Object.entries(FIREWALL_ACTIONS_LANG[lang]),
    "firewall.status": Object.entries(FIREWALL_STATUSES_LANG[lang]),
    "contacts.kind": Object.entries(CONTACT_KINDS_LANG[lang]),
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
  if (field === "reviewed_at" || field === "review_due" || field === "updated_at" || field === "created_at") return value.slice(0, 10);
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
      name: t("Danh sách dự án", "Projects directory"),
      definition: report("projects", [
        ["category", t("Nhóm dự án", "Group")],
        ["name", t("Tên dự án", "Project")],
        ["code", t("Mã dự án", "Code")],
        ["owner", "Owner"],
        ["pm", "PM"],
        ["bo", t("BO hạ tầng", "Infra BO")],
        ["app_bo", t("BO ứng dụng", "App BO")],
        ["project_dev", t("Dev dự án", "Project dev")],
        ["deploy_dev", t("Dev triển khai", "Deploy dev")],
        ["servers", "Servers"],
        ["domains", t("Tên miền", "Domains")],
      ]),
    },
    {
      name: t("Server theo dự án", "Servers by project"),
      definition: report("servers", [
        ["project_name", t("Dự án", "Project")],
        ["name", "Server"],
        ["primary_ip", "IP"],
        ["role", t("Chức năng", "Role")],
        ["services", t("Dịch vụ chạy", "Services")],
        ["cpu", "CPU"],
        ["ram_gb", "RAM (GB)"],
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
          ["services", t("Dịch vụ chạy", "Services")],
          ["ports", t("Port", "Ports")],
        ],
        [{ field: "environment", operator: "is", value: "production" }],
      ),
    },
    {
      name: t("Dịch vụ chạy trên server", "Running server services"),
      definition: report("server_services", [
        ["project_name", t("Dự án", "Project")],
        ["server_name", "Server"],
        ["primary_ip", "IP"],
        ["name", t("Dịch vụ", "Service")],
        ["kind", t("Loại", "Type")],
        ["version", t("Phiên bản", "Version")],
        ["port", "Port"],
        ["status", t("Trạng thái", "Status")],
        ["config_path", t("Cấu hình", "Config path")],
      ]),
    },
    {
      name: t("Tên miền & SSL", "Domains & SSL"),
      definition: report("domains", [
        ["kind", t("Loại", "Kind")],
        ["name", t("Tên miền / SSL", "Domain / SSL")],
        ["port", "Port"],
        ["path", "Subpath"],
        ["project_name", t("Dự án", "Project")],
        ["record_type", t("Loại DNS", "Record")],
        ["target", t("Đích", "Target")],
        ["provider", t("Nhà cung cấp", "Provider")],
        ["proxied", "Proxy"],
        ["zero_trust", "Zero Trust"],
        ["expires_on", t("Hết hạn", "Expires")],
      ]),
    },
    {
      name: t("Firewall & NAT", "Firewall & NAT"),
      definition: report("firewall", [
        ["project_name", t("Dự án", "Project")],
        ["direction", t("Chiều", "Direction")],
        ["action", t("Hành động", "Action")],
        ["source", t("Nguồn", "Source")],
        ["destination", t("Đích", "Destination")],
        ["port", "Port"],
        ["protocol", t("Giao thức", "Protocol")],
        ["status", t("Trạng thái", "Status")],
      ]),
    },
    {
      name: t("IP đang dùng", "IPs in use"),
      definition: report("ips", [
        ["prefix", t("Dải IP", "Prefix")],
        ["address", "IP"],
        ["used_by", t("Dùng cho", "Used by")],
        ["server", "Server"],
        ["contact", t("Nhân sự", "Staff")],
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
      name: t("Danh bạ nhân sự", "Contacts directory"),
      definition: report("contacts", [
        ["employee_code", t("Mã NV", "Emp. ID")],
        ["username", t("Tài khoản", "Account")],
        ["name", t("Họ và tên", "Full name")],
        ["email", "Email"],
        ["phone", t("Điện thoại", "Phone")],
        ["department", t("Phòng ban", "Department")],
        ["active", t("Đang làm việc", "Active")],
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
  ];
}

export const PRESETS = reportPresets("vi");

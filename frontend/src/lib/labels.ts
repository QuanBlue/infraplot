/** Localized names for the fixed values the API uses. */
import type { AssetStatus, Environment, NodeKind, Permission, ProjectRole, Role, SecretKind, ServerStatus, VulnerabilityStatus } from "../api/types";
import { type Lang, getLang } from "./i18n";

export type Tone = "ok" | "warn" | "error" | "off";

export const ENVIRONMENTS: Record<Environment, string> = {
  production: "Production",
  staging: "Staging",
  development: "Dev",
  test: "Test",
  dr: "DR",
};

const SERVER_STATUS_BY_LANG: Record<Lang, Record<ServerStatus, [string, Tone]>> = {
  vi: {
    active: ["Đang chạy", "ok"],
    maintenance: ["Bảo trì", "warn"],
    planned: ["Dự kiến", "off"],
    retired: ["Ngừng dùng", "off"],
  },
  en: {
    active: ["Active", "ok"],
    maintenance: ["Maintenance", "warn"],
    planned: ["Planned", "off"],
    retired: ["Retired", "off"],
  },
};

export const serverStatuses = (lang: Lang = getLang()) => SERVER_STATUS_BY_LANG[lang];
export const SERVER_STATUS = SERVER_STATUS_BY_LANG.vi;

const ASSET_STATUS_BY_LANG: Record<Lang, Record<AssetStatus, [string, Tone]>> = {
  vi: {
    in_use: ["Đang dùng", "ok"],
    in_stock: ["Trong kho", "off"],
    repair: ["Đang sửa", "warn"],
    lost: ["Thất lạc", "error"],
    retired: ["Ngừng dùng", "off"],
  },
  en: {
    in_use: ["In use", "ok"],
    in_stock: ["In stock", "off"],
    repair: ["In repair", "warn"],
    lost: ["Lost", "error"],
    retired: ["Retired", "off"],
  },
};

export const assetStatuses = (lang: Lang = getLang()) => ASSET_STATUS_BY_LANG[lang];
export const ASSET_STATUS = ASSET_STATUS_BY_LANG.vi;

export const vulnSeverities = (lang: Lang = getLang()): Record<string, [string, Tone]> => ({
  critical: [lang === "vi" ? "Nghiêm trọng" : "Critical", "error"],
  high: [lang === "vi" ? "Cao" : "High", "error"],
  medium: [lang === "vi" ? "Trung bình" : "Medium", "warn"],
  low: [lang === "vi" ? "Thấp" : "Low", "ok"],
  info: [lang === "vi" ? "Thông tin" : "Info", "off"],
});

export const vulnStatuses = (lang: Lang = getLang()): Record<VulnerabilityStatus, [string, Tone]> => ({
  open: [lang === "vi" ? "Đang mở" : "Open", "error"],
  in_progress: [lang === "vi" ? "Đang xử lý" : "In progress", "warn"],
  fixed: [lang === "vi" ? "Đã khắc phục" : "Fixed", "ok"],
  verified: [lang === "vi" ? "Đã xác minh" : "Verified", "ok"],
  accepted_risk: [lang === "vi" ? "Chấp nhận rủi ro" : "Accepted risk", "warn"],
  false_positive: [lang === "vi" ? "Cảnh báo nhầm" : "False positive", "off"],
  reopened: [lang === "vi" ? "Mở lại" : "Reopened", "error"],
});

export const vulnSources = (lang: Lang = getLang()): Record<string, string> => ({
  manual: lang === "vi" ? "Thủ công" : "Manual",
  excel: "Excel",
  csv: "CSV",
  sarif: "SARIF",
  nuclei: "Nuclei",
  nessus: "Nessus",
  burp: "Burp Suite",
  openvas: "OpenVAS",
});

export const attachmentCategories = (lang: Lang = getLang()): Record<string, string> => ({
  general: lang === "vi" ? "Chung" : "General",
  poc: "PoC",
  fix_evidence: lang === "vi" ? "Bằng chứng fix" : "Fix evidence",
  retest: lang === "vi" ? "Kiểm tra lại" : "Retest",
});

const ROLES_BY_LANG: Record<Lang, Record<Role, [string, string]>> = {
  vi: {
    superadmin: ["Super Admin", "Toàn quyền quản lý ứng dụng, người dùng, sao lưu và tất cả dự án."],
    project_admin: ["Admin Dự án", "Quản lý mọi dự án, server, thông tin đăng nhập server, sơ đồ, lỗ hổng, báo cáo và tài khoản người dùng."],
    office_admin: ["Admin Văn phòng IT", "Quản lý thiết bị, mạng, báo cáo và tài khoản người dùng. Chỉ xem các dự án được gán."],
    user: ["Người dùng", "Quyền theo từng dự án được gán và nhóm quyền bổ sung."],
  },
  en: {
    superadmin: ["Super Admin", "Full access to application settings, users, backups, and all projects."],
    project_admin: ["Project Admin", "Manages all projects, servers, server credentials, maps, vulnerabilities, reports and ordinary user accounts."],
    office_admin: ["Office IT Admin", "Manages assets, networks, reports and ordinary user accounts. Sees assigned projects."],
    user: ["User", "Permissions based on assigned projects and additional permission groups."],
  },
};

export const roleLabels = (lang: Lang = getLang()) => ROLES_BY_LANG[lang];
export const ROLES = ROLES_BY_LANG.vi;

const PROJECT_ROLES_BY_LANG: Record<Lang, Record<ProjectRole, [string, string]>> = {
  vi: {
    owner: ["Owner", "Quản lý thông tin, lưu trữ dự án, phân quyền BO và thành viên, quản lý hạ tầng và mật khẩu."],
    infra_bo: ["BO hạ tầng", "Quản lý hạ tầng, sơ đồ, lỗ hổng và mật khẩu trong dự án."],
    app_bo: ["BO ứng dụng", "Quản lý hạ tầng, sơ đồ, lỗ hổng và mật khẩu trong dự án."],
    member: ["Thành viên", "Xem server, sơ đồ và xuất báo cáo của dự án này."],
  },
  en: {
    owner: ["Owner", "Manage project details, archiving, BOs, members, infrastructure and secrets."],
    infra_bo: ["Infra BO", "Manage infrastructure, maps, vulnerabilities and secrets in this project."],
    app_bo: ["App BO", "Manage infrastructure, maps, vulnerabilities and secrets in this project."],
    member: ["Member", "View servers, maps, and export reports for this project."],
  },
};

export const projectRoleLabels = (lang: Lang = getLang()) => PROJECT_ROLES_BY_LANG[lang];
export const PROJECT_ROLES = PROJECT_ROLES_BY_LANG.vi;

const PERMISSIONS_BY_LANG: Record<Lang, [string, [Permission, string][]][]> = {
  vi: [
    [
      "Dự án và server",
      [
        ["projects.view", "Xem mọi dự án"],
        ["projects.edit", "Thêm, sửa dự án và thành viên"],
        ["servers.edit", "Thêm, sửa server"],
        ["maps.edit", "Vẽ server map"],
      ],
    ],
    [
      "Lỗ hổng ATTT",
      [
        ["vulnerabilities.view", "Xem tất cả lỗ hổng ATTT"],
        ["vulnerabilities.edit", "Tạo, gán, kiểm duyệt & đóng lỗ hổng ATTT"],
      ],
    ],
    [
      "Mạng",
      [
        ["networks.view", "Xem dải mạng và IP"],
        ["networks.edit", "Sửa dải mạng và IP"],
      ],
    ],
    [
      "Thiết bị và báo cáo",
      [
        ["assets.view", "Xem PC, thiết bị"],
        ["assets.edit", "Thêm, bàn giao, kiểm kê thiết bị"],
        ["reports.edit", "Lưu mẫu báo cáo"],
      ],
    ],
    [
      "Mật khẩu server",
      [
        ["secrets.view", "Xem mật khẩu, khóa SSH"],
        ["secrets.edit", "Thêm, đổi mật khẩu, khóa SSH"],
      ],
    ],
  ],
  en: [
    [
      "Projects & servers",
      [
        ["projects.view", "View all projects"],
        ["projects.edit", "Create/edit projects and members"],
        ["servers.edit", "Create/edit servers"],
        ["maps.edit", "Edit server maps"],
      ],
    ],
    [
      "Security vulnerabilities",
      [
        ["vulnerabilities.view", "View all security vulnerabilities"],
        ["vulnerabilities.edit", "Create, assign, verify & close security vulnerabilities"],
      ],
    ],
    [
      "Network",
      [
        ["networks.view", "View prefixes and IPs"],
        ["networks.edit", "Edit prefixes and IPs"],
      ],
    ],
    [
      "Assets & reports",
      [
        ["assets.view", "View PCs and devices"],
        ["assets.edit", "Add, hand over, and inventory devices"],
        ["reports.edit", "Save report templates"],
      ],
    ],
    [
      "Server secrets",
      [
        ["secrets.view", "View passwords and SSH keys"],
        ["secrets.edit", "Add or update passwords and SSH keys"],
      ],
    ],
  ],
};

export const permissionGroups = (lang: Lang = getLang()) => PERMISSIONS_BY_LANG[lang];
export const PERMISSIONS = PERMISSIONS_BY_LANG.vi;

/** Mirrors `User::can` on the server, only to explain what each role includes. */
export const ROLE_PERMISSIONS: Record<Role, (permission: Permission) => boolean> = {
  superadmin: () => true,
  project_admin: (permission) => ["projects.view", "projects.edit", "servers.edit", "maps.edit", "vulnerabilities.view", "vulnerabilities.edit", "reports.edit", "secrets.view", "secrets.edit"].includes(permission),
  office_admin: (permission) => ["assets.view", "assets.edit", "networks.view", "networks.edit", "reports.edit"].includes(permission),
  user: () => false,
};

const SECRET_KINDS_BY_LANG: Record<Lang, Record<SecretKind, string>> = {
  vi: {
    password: "Mật khẩu",
    db_account: "Tài khoản DB",
    ssh_key: "Khóa SSH / PEM",
    api_key: "API Key / Token",
    certificate: "Chứng chỉ / PEM",
    other: "Khác",
  },
  en: {
    password: "Password",
    db_account: "Database account",
    ssh_key: "SSH / PEM key",
    api_key: "API key / Token",
    certificate: "Certificate / PEM",
    other: "Other",
  },
};

export const secretKinds = (lang: Lang = getLang()) => SECRET_KINDS_BY_LANG[lang];
export const SECRET_KINDS = SECRET_KINDS_BY_LANG.vi;

const NODE_KINDS_BY_LANG: Record<Lang, Record<NodeKind, string>> = {
  vi: {
    server: "Server",
    internet: "Internet",
    firewall: "Firewall",
    load_balancer: "Load balancer",
    vpn: "VPN",
    database: "Database",
    cache: "Cache / Redis",
    queue: "Message Queue",
    object_storage: "Object Storage / Bucket",
    cluster: "Cluster / K8s",
    switch: "Router / Switch",
    cdn: "Cloud / CDN",
    cloudflare: "Cloudflare",
    domain: "Domain",
    monitoring: "Monitoring",
    zone: "Vùng mạng",
    note: "Ghi chú",
  },
  en: {
    server: "Server",
    internet: "Internet",
    firewall: "Firewall",
    load_balancer: "Load balancer",
    vpn: "VPN",
    database: "Database",
    cache: "Cache / Redis",
    queue: "Message Queue",
    object_storage: "Object Storage / Bucket",
    cluster: "Cluster / K8s",
    switch: "Router / Switch",
    cdn: "Cloud / CDN",
    cloudflare: "Cloudflare",
    domain: "Domain",
    monitoring: "Monitoring",
    zone: "Network zone",
    note: "Note",
  },
};

export const nodeKinds = (lang: Lang = getLang()) => NODE_KINDS_BY_LANG[lang];
export const NODE_KINDS = NODE_KINDS_BY_LANG.vi;

const ISSUES_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: {
    not_reviewed: "Quá hạn rà soát",
    no_ports: "Chưa khai báo port",
    retired_with_ip: "Ngừng dùng, còn giữ IP",
    inactive_contact: "Người phụ trách đã nghỉ",
    warranty_ending: "Sắp hết bảo hành",
    domain_expiring: "Domain / SSL sắp hết hạn",
    cert_expiring: "Chứng chỉ TLS sắp hết hạn",
    vuln_overdue: "Lỗ hổng quá hạn SLA",
    vuln_due_soon: "Lỗ hổng sắp đến hạn SLA",
    vuln_pending_retest: "Lỗ hổng chờ kiểm tra lại (Retest)",
    vuln_risk_expiring: "Chấp nhận rủi ro sắp hết hạn",
  },
  en: {
    not_reviewed: "Review overdue",
    no_ports: "No ports declared",
    retired_with_ip: "Retired, still holding IP",
    inactive_contact: "Inactive contact",
    warranty_ending: "Warranty ending soon",
    domain_expiring: "Domain / SSL expiring",
    cert_expiring: "TLS certificate expiring",
    vuln_overdue: "Overdue vulnerability",
    vuln_due_soon: "Vulnerability due soon",
    vuln_pending_retest: "Vulnerability pending retest",
    vuln_risk_expiring: "Accepted risk expiring",
  },
};

export const issueLabels = (lang: Lang = getLang()) => ISSUES_BY_LANG[lang];
export const ISSUES = ISSUES_BY_LANG.vi;

const ACTIONS_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: {
    add_service: "đã thêm dịch vụ",
    update_service: "đã sửa dịch vụ",
    delete_service: "đã xóa dịch vụ",
    import: "đã nhập dữ liệu",
    comment: "đã bình luận",
    upload_cert: "đã tải chứng chỉ lên",
    download_cert: "đã tải chứng chỉ xuống",
    delete_cert: "đã xóa chứng chỉ",
    update_monitor: "đã đổi giám sát của",
    set_monitor_login: "đã đặt tài khoản kiểm tra đăng nhập cho",
    change_monitor_login: "đã đổi tài khoản kiểm tra đăng nhập của",
    remove_monitor_login: "đã gỡ tài khoản kiểm tra đăng nhập của",
    resume_monitor_login: "đã cho chạy lại kiểm tra đăng nhập của",
    save: "đã lưu",
    approved: "đã duyệt yêu cầu",
    rejected: "đã từ chối yêu cầu",
    reopen: "đã mở lại",
    status_change: "đã đổi trạng thái",
    create: "đã thêm",
    update: "đã sửa",
    delete: "đã xóa",
    review: "đã rà soát",
    release_ips: "đã thu hồi IP của",
    login: "đã đăng nhập",
    view_as: "đã xem ứng dụng bằng tài khoản",
    end_view_as: "đã thôi xem bằng tài khoản",
    export: "đã xuất báo cáo",
    set_members: "đã đổi thành viên",
    set_projects: "đã đổi dự án được xem",
    change_password: "đã đổi mật khẩu",
    reset_password: "đã cấp lại mật khẩu cho",
    reset_two_factor: "đã đặt lại xác thực hai lớp cho",
    enable_two_factor: "đã bật xác thực hai lớp",
    disable_two_factor: "đã tắt xác thực hai lớp",
    hand_over: "đã bàn giao",
    return: "đã nhận lại",
    restore: "đã khôi phục",
    purge: "đã xóa vĩnh viễn",
    approve: "đã phê duyệt",
    reject: "đã từ chối",
    rotate_key: "đã đổi khóa mã hóa",
    archive: "đã lưu trữ",
    attach: "đã đính kèm file vào",
    detach: "đã gỡ file khỏi",
    close: "đã chốt",
    confirm: "đã xác nhận nhận",
    release: "đã bỏ giữ chỗ",
    reserve: "đã giữ chỗ",
    set_ips: "đã đổi IP của",
    verify_two_factor: "đã nhập mã hai lớp",
    accept: "đã chấp nhận",
    undo: "đã hoàn tác",
  },
  en: {
    add_service: "added service",
    update_service: "updated service",
    delete_service: "deleted service",
    import: "imported",
    comment: "commented",
    upload_cert: "uploaded certificate",
    download_cert: "downloaded certificate",
    delete_cert: "deleted certificate",
    update_monitor: "updated monitoring of",
    set_monitor_login: "set the sign-in check account of",
    change_monitor_login: "changed the sign-in check account of",
    remove_monitor_login: "removed the sign-in check account of",
    resume_monitor_login: "resumed the sign-in check of",
    save: "saved",
    approved: "approved request",
    rejected: "rejected request",
    reopen: "reopened",
    status_change: "changed status",
    create: "created",
    update: "updated",
    delete: "deleted",
    review: "reviewed",
    release_ips: "released IPs of",
    login: "signed in",
    view_as: "viewed the app as",
    end_view_as: "stopped viewing the app as",
    export: "exported a report",
    set_members: "updated members of",
    set_projects: "updated visible projects of",
    change_password: "changed password",
    reset_password: "reset password for",
    reset_two_factor: "reset 2FA for",
    enable_two_factor: "enabled 2FA",
    disable_two_factor: "disabled 2FA",
    hand_over: "handed over",
    return: "received back",
    restore: "restored",
    purge: "permanently deleted",
    approve: "approved",
    reject: "rejected",
    rotate_key: "rotated encryption key",
    archive: "archived",
    attach: "attached a file to",
    detach: "removed a file from",
    close: "closed",
    confirm: "confirmed receipt of",
    release: "released reservation",
    reserve: "reserved",
    set_ips: "updated IPs of",
    verify_two_factor: "verified 2FA code",
    accept: "accepted",
    undo: "undid",
  },
};

export const actionLabels = (lang: Lang = getLang()) => ACTIONS_BY_LANG[lang];
export const ACTIONS = ACTIONS_BY_LANG.vi;

const ENTITIES_BY_LANG: Record<Lang, Record<string, string>> = {
  vi: {
    mailbox: "hộp thư",
    subnet: "mạng con",
    vpc: "VPC",
    peering: "kết nối ngang hàng",
    firewall_rule: "quy tắc tường lửa",
    rule_exception: "ngoại lệ luật mạng",
    domain: "tên miền",
    alert_settings: "cài đặt cảnh báo",
    security_group: "nhóm bảo mật",
    server_group: "nhóm máy chủ",
    server: "server",
    project: "dự án",
    vulnerability: "lỗ hổng ATTT",
    vulnerability_sla_settings: "SLA lỗ hổng ATTT",
    asset: "thiết bị",
    user: "tài khoản",
    account_request: "yêu cầu tài khoản",
    contact: "người phụ trách",
    catalog: "danh mục",
    network: "vùng mạng",
    prefix: "dải mạng",
    ip: "IP",
    internet_link: "đường internet",
    map: "sơ đồ",
    report: "",
    report_template: "mẫu báo cáo",
    permission_group: "nhóm quyền",
    secret: "thông tin đăng nhập",
    project_doc: "tài liệu vận hành",
    attachment: "file",
    inventory: "đợt kiểm kê",
    api_token: "mã API",
    backup: "bản sao lưu",
    system: "",
  },
  en: {
    mailbox: "mailbox",
    subnet: "subnet",
    vpc: "VPC",
    peering: "peering",
    firewall_rule: "firewall rule",
    rule_exception: "network rule exception",
    domain: "domain",
    alert_settings: "alert settings",
    security_group: "security group",
    server_group: "server group",
    server: "server",
    project: "project",
    vulnerability: "vulnerability",
    vulnerability_sla_settings: "vulnerability SLA",
    asset: "device",
    user: "user",
    account_request: "account request",
    contact: "contact",
    catalog: "catalog",
    network: "network",
    prefix: "prefix",
    ip: "IP",
    internet_link: "internet link",
    map: "map",
    report: "",
    report_template: "report template",
    permission_group: "permission group",
    secret: "credential",
    project_doc: "ops doc",
    attachment: "file",
    inventory: "inventory",
    api_token: "API token",
    backup: "backup",
    system: "",
  },
};

export const entityLabels = (lang: Lang = getLang()) => ENTITIES_BY_LANG[lang];
export const ENTITIES = ENTITIES_BY_LANG.vi;

/** Vietnamese names for the fixed values the API uses. */
import type { AssetStatus, Environment, NodeKind, Permission, Role, SecretKind, ServerStatus } from "../api/types";

export type Tone = "ok" | "warn" | "error" | "off";

export const ENVIRONMENTS: Record<Environment, string> = {
  production: "Production",
  staging: "Staging",
  development: "Dev",
  test: "Test",
  dr: "DR",
};

export const SERVER_STATUS: Record<ServerStatus, [string, Tone]> = {
  active: ["Đang chạy", "ok"],
  maintenance: ["Bảo trì", "warn"],
  planned: ["Dự kiến", "off"],
  retired: ["Ngừng dùng", "off"],
};

export const ASSET_STATUS: Record<AssetStatus, [string, Tone]> = {
  in_use: ["Đang dùng", "ok"],
  in_stock: ["Trong kho", "off"],
  repair: ["Đang sửa", "warn"],
  lost: ["Thất lạc", "error"],
  retired: ["Ngừng dùng", "off"],
};

export const ROLES: Record<Role, [string, string]> = {
  admin: ["Quản trị", "Toàn quyền, gồm người dùng, phân quyền và sao lưu."],
  it: ["Nhân viên IT", "Sửa server, IP, dự án, thiết bị. Xem mật khẩu server chỉ khi được cấp thêm."],
  project: ["Thành viên dự án", "Chỉ xem server và sơ đồ của dự án được chọn."],
  hr: ["HCNS, kế toán", "Quản lý PC, thiết bị và báo cáo tài sản."],
  employee: ["Nhân viên", "Chỉ xem và xác nhận thiết bị mình đang giữ."],
};

export const PERMISSIONS: [string, [Permission, string][]][] = [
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
];

/** Mirrors `User::can` on the server, only to explain what each role includes. */
export const ROLE_PERMISSIONS: Record<Role, (permission: Permission) => boolean> = {
  admin: () => true,
  it: (permission) => !permission.startsWith("secrets."),
  project: () => false,
  hr: (permission) => permission.startsWith("assets.") || permission === "reports.edit",
  employee: () => false,
};

export const SECRET_KINDS: Record<SecretKind, string> = {
  password: "Mật khẩu",
  ssh_key: "Khóa SSH",
  other: "Khác",
};

export const NODE_KINDS: Record<NodeKind, string> = {
  server: "Server",
  internet: "Internet",
  firewall: "Firewall",
  load_balancer: "Load balancer",
  vpn: "VPN",
  zone: "Vùng mạng",
  note: "Ghi chú",
};

export const ISSUES: Record<string, string> = {
  not_reviewed: "Quá hạn rà soát",
  no_ports: "Chưa khai báo port",
  retired_with_ip: "Ngừng dùng, còn giữ IP",
  inactive_contact: "Người phụ trách đã nghỉ",
  warranty_ending: "Sắp hết bảo hành",
};

export const ACTIONS: Record<string, string> = {
  create: "đã thêm",
  update: "đã sửa",
  delete: "đã xóa",
  review: "đã rà soát",
  release_ips: "đã thu hồi IP của",
  login: "đã đăng nhập",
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
};

export const ENTITIES: Record<string, string> = {
  server: "server",
  project: "dự án",
  asset: "thiết bị",
  user: "tài khoản",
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
  attachment: "file",
  inventory: "đợt kiểm kê",
  api_token: "mã API",
  backup: "bản sao lưu",
  system: "",
};

import { useContext, useState } from "react";
import { Link } from "react-router";
import { Icon, type IconName, Logo } from "../components/Icon";
import { LangSwitch, Status } from "../components/ui";
import { copyText } from "../lib/clipboard";
import { matches } from "../lib/format";
import { type Lang, useI18n, useT } from "../lib/i18n";
import { switchTheme } from "../lib/store";
import { MeContext } from "../me";
import "../styles/landing.css";

const SOURCE = "https://github.com/QuanBlue/infraplot";
const WIKI = `${SOURCE}/wiki`;
const RELEASES = `${SOURCE}/releases/latest`;

type PreviewTab = "servers" | "map" | "office" | "vulns";

export function Landing({ staticSite = false }: { staticSite?: boolean } = {}) {
  const t = useT();
  const signedIn = !staticSite && !!useContext(MeContext);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("theme-dark"));

  const toggleTheme = (event: React.MouseEvent) => {
    const next = !document.documentElement.classList.contains("theme-dark");
    switchTheme(next ? "dark" : "light", { x: event.clientX, y: event.clientY });
    setDark(next);
  };

  return (
    <div className="lp">
      {/* App-matched Topbar */}
      <header className="lp-nav">
        <div className="lp-container lp-nav__inner">
          <a href="#top" className="lp-brand">
            <Logo size={22} />
            <span className="lp-brand__word">
              <strong>INFRA</strong>
              <span>PLOT</span>
            </span>
          </a>
          <nav className="lp-nav__links" aria-label={t("Điều hướng", "Navigation")}>
            <a href="#workspace">{t("Giao diện", "Workspace")}</a>
            <a href="#features">{t("Tính năng", "Features")}</a>
            <a href="#rbac">{t("Phân quyền", "RBAC")}</a>
            <a href="#security">{t("Bảo mật", "Security")}</a>
            <a href="#install">{t("Triển khai", "Self-host")}</a>
            <a href={WIKI} target="_blank" rel="noreferrer">
              Wiki
            </a>
          </nav>
          <div className="lp-nav__actions">
            <LangSwitch />
            <button
              type="button"
              className="lp-icon-btn"
              aria-label={dark ? t("Chế độ sáng", "Light mode") : t("Chế độ tối", "Dark mode")}
              onClick={toggleTheme}
            >
              <Icon name={dark ? "sun" : "moon"} size={15} />
            </button>
            {staticSite ? (
              <a className="lp-btn lp-btn--primary" href={RELEASES} target="_blank" rel="noreferrer">
                {t("Bản mới nhất", "Latest release")}
                <Icon name="right" size={14} />
              </a>
            ) : (
              <Link className="lp-btn lp-btn--primary" to={signedIn ? "/overview" : "/login"}>
                {signedIn ? t("Vào ứng dụng", "Open app") : t("Đăng nhập", "Sign in")}
                <Icon name="right" size={14} />
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* Hero + Interactive App Shell Showcase */}
      <section id="top" className="lp-hero">
        <div className="lp-hero__dots" aria-hidden="true" />
        <div className="lp-container lp-hero__content">
          <span className="lp-pill">
            <span className="lp-pill__dot" />
            {t(
              "Self-hosted · Một binary Rust & PostgreSQL · Mã hóa toàn bộ DB",
              "Self-hosted · Single Rust binary & PostgreSQL · Full DB encryption",
            )}
          </span>
          <h1 className="lp-hero__title">
            {t("Vẽ rõ hạ tầng.", "Map your infrastructure.")}
            <br />
            <span className="lp-hero__muted">{t("Nắm chắc từng server.", "Know every server.")}</span>
          </h1>
          <p className="lp-hero__sub">
            {t(
              "Không gian làm việc gọn gàng để quản lý dự án, server, Cloud VPC & Security Group, sơ đồ mạng, lỗ hổng ATTT, IP văn phòng và thiết bị IT — phân quyền theo vai trò và bảo vệ bằng mã hóa AES-256-GCM.",
              "A crisp operational workspace for projects, servers, Cloud VPCs & Security Groups, topology maps, vulnerabilities, office IPAM and IT assets — with scoped RBAC and AES-256-GCM at-rest encryption.",
            )}
          </p>
          <div className="lp-hero__cta">
            {staticSite ? (
              <>
                <a className="lp-btn lp-btn--primary lp-btn--lg" href="#install">
                  {t("Triển khai với Docker", "Deploy with Docker")}
                  <Icon name="right" size={15} />
                </a>
                <a className="lp-btn lp-btn--outline lp-btn--lg" href={RELEASES} target="_blank" rel="noreferrer">
                  {t("Xem bản Release", "View releases")}
                </a>
              </>
            ) : (
              <>
                <Link className="lp-btn lp-btn--primary lp-btn--lg" to={signedIn ? "/overview" : "/login"}>
                  {signedIn ? t("Mở InfraPlot", "Open InfraPlot") : t("Đăng nhập ứng dụng", "Sign in to app")}
                  <Icon name="right" size={15} />
                </Link>
                <a className="lp-btn lp-btn--outline lp-btn--lg" href="#install">
                  {t("Triển khai với Docker", "Deploy with Docker")}
                </a>
              </>
            )}
            <a className="lp-btn lp-btn--ghost lp-btn--lg" href={SOURCE} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>

          <div className="lp-metrics">
            <div>
              <b className="mono">1 binary</b>
              <span>{t("Rust + React nhúng sẵn", "Rust + embedded React")}</span>
            </div>
            <div>
              <b className="mono">AES-256-GCM</b>
              <span>{t("Mã hóa từng dòng DB & sao lưu", "Per-row DB encryption & backups")}</span>
            </div>
            <div>
              <b className="mono">Scoped RBAC</b>
              <span>{t("Admin Dự án · Văn phòng · Owner · BO", "Project · Office Admin · Owner · BO")}</span>
            </div>
            <div>
              <b className="mono">2FA + Email</b>
              <span>{t("TOTP, Email OTP & thông báo tự động", "TOTP, Email OTP & event alerts")}</span>
            </div>
          </div>

          <div id="workspace" className="lp-shell-wrap">
            <AppShellPreview />
          </div>
        </div>
      </section>

      {/* Interactive Bento Capabilities */}
      <section id="features" className="lp-section">
        <div className="lp-container">
          <div className="lp-section__head">
            <span className="lp-eyebrow">{t("Trải nghiệm vận hành hằng ngày", "Built for daily operations")}</span>
            <h2>{t("Mọi thứ nhóm hạ tầng & IT văn phòng cần trong một giao diện", "Everything ops & office IT teams need in one workspace")}</h2>
            <p>
              {t(
                "Đồng nhất thiết kế với ứng dụng thực tế — tối giản, rõ ràng, tra cứu tức thì. Thử tương tác ngay bên dưới.",
                "True to the application itself — crisp surfaces, high contrast, zero clutter. Try the live widgets below.",
              )}
            </p>
          </div>

          <div className="lp-bento">
            <article className="lp-card lp-card--wide">
              <div className="lp-card__head">
                <span className="lp-card__icon">
                  <Icon name="search" size={15} />
                </span>
                <div>
                  <h3>{t("Tìm kiếm toàn cục tức thì (⌘K)", "Instant global search (⌘K)")}</h3>
                  <p>
                    {t(
                      "Tra cứu theo tên server, IP, VMID, dự án, thiết bị hoặc người phụ trách.",
                      "Find any server, IP, VMID, project, device, or owner in milliseconds.",
                    )}
                  </p>
                </div>
              </div>
              <SearchSample />
            </article>

            <article className="lp-card">
              <div className="lp-card__head">
                <span className="lp-card__icon">
                  <Icon name="globe" size={15} />
                </span>
                <div>
                  <h3>{t("IPAM văn phòng trực quan", "Visual office IPAM")}</h3>
                  <p>
                    {t(
                      "Nhìn lưới IP biết ngay ô trống, đang dùng hay nhân sự đã nghỉ chưa thu hồi.",
                      "Spot free, allocated, and inactive-staff unreleased IPs at a glance.",
                    )}
                  </p>
                </div>
              </div>
              <IpamSample />
            </article>
          </div>
        </div>
      </section>

      {/* Scoped RBAC Matrix */}
      <section id="rbac" className="lp-section lp-section--tinted">
        <div className="lp-container">
          <div className="lp-section__head">
            <span className="lp-eyebrow">{t("Phân quyền thực tế cho doanh nghiệp", "Enterprise-ready RBAC")}</span>
            <h2>{t("Tách bạch Dự án & Văn phòng IT, rõ quyền tới từng Owner và BO", "Clean separation between Projects & Office IT")}</h2>
            <p>
              {t(
                "Không còn cảnh một tài khoản admin thấy toàn bộ dữ liệu nhạy cảm. Mỗi vai trò chỉ thấy và sửa đúng phạm vi phụ trách.",
                "Every role sees and edits only what it owns — from Super Admin and scoped admins down to project Owners and Infra/App BOs.",
              )}
            </p>
          </div>
          <RbacShowcase />
        </div>
      </section>

      {/* Security & Hardening */}
      <section id="security" className="lp-section">
        <div className="lp-container">
          <div className="lp-section__head">
            <span className="lp-eyebrow">{t("An toàn & mã hóa mặc định", "Security by design")}</span>
            <h2>{t("Bảo vệ dữ liệu hạ tầng nhạy cảm từ lớp ứng dụng", "Built from the ground up for sensitive infrastructure data")}</h2>
          </div>
          <SecurityGrid />
        </div>
      </section>

      {/* Self-host Docker Quickstart */}
      <section id="install" className="lp-section lp-section--tinted">
        <div className="lp-container">
          <InstallPanel />
        </div>
      </section>

      <footer className="lp-footer">
        <div className="lp-container lp-footer__inner">
          <div className="lp-brand">
            <Logo size={18} />
            <span className="lp-brand__word">
              <strong>INFRA</strong>
              <span>PLOT</span>
            </span>
          </div>
          <p className="lp-muted">
            {t("Mã nguồn mở · Apache-2.0 · Tự vận hành bằng Docker", "Open Source · Apache-2.0 · Self-hosted with Docker")}
          </p>
          <div className="lp-footer__links">
            <a href={SOURCE} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a href={WIKI} target="_blank" rel="noreferrer">
              Wiki
            </a>
            <a href={RELEASES} target="_blank" rel="noreferrer">
              Releases
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

function AppShellPreview() {
  const t = useT();
  const [tab, setTab] = useState<PreviewTab>("servers");
  const nav: [PreviewTab, IconName, string][] = [
    ["servers", "folder", t("Dự án & Server", "Projects & Servers")],
    ["map", "map", t("Sơ đồ hạ tầng", "Server Map")],
    ["office", "screen", t("Văn phòng IT", "Office IT")],
    ["vulns", "shield", t("Lỗ hổng ATTT", "Vulnerabilities")],
  ];

  return (
    <div className="lp-shell" aria-label={t("Xem trước giao diện InfraPlot", "InfraPlot interface preview")}>
      <aside className="lp-shell__side">
        <div className="lp-shell__brand">
          <Logo size={17} />
          <span>
            <strong>INFRA</strong>PLOT
          </span>
        </div>
        <div className="lp-shell__group">{t("Phân hệ", "Modules")}</div>
        {nav.map(([key, icon, label]) => (
          <button
            key={key}
            type="button"
            className={`lp-shell__nav ${tab === key ? "is-active" : ""}`}
            onClick={() => setTab(key)}
          >
            <Icon name={icon} size={14} />
            <span>{label}</span>
          </button>
        ))}
        <div className="lp-shell__foot">
          <span className="lp-shell__avatar">QA</span>
          <div>
            <b>quannt39</b>
            <span>Super Admin</span>
          </div>
        </div>
      </aside>

      <div className="lp-shell__main">
        <div className="lp-shell__topbar">
          <span className="lp-shell__crumb">
            {nav.find(([k]) => k === tab)?.[2]}
          </span>
          <span className="lp-shell__search">
            <Icon name="search" size={12} />
            <span>{t("Tìm tên, IP, VMID, owner…", "Search name, IP, VMID, owner…")}</span>
            <kbd className="mono">⌘K</kbd>
          </span>
        </div>

        <div className="lp-shell__body">
          {tab === "servers" && (
            <div className="lp-table-wrap">
              <div className="lp-mini-kpis">
                <div>
                  <span>{t("Dự án", "Projects")}</span>
                  <b>16</b>
                </div>
                <div>
                  <span>Servers</span>
                  <b>105</b>
                </div>
                <div>
                  <span>{t("Sắp hết SSL", "SSL expiring")}</span>
                  <b className="text-warn">2</b>
                </div>
              </div>
              <table className="lp-mini-table">
                <thead>
                  <tr>
                    <th>Server</th>
                    <th>IP</th>
                    <th>{t("Môi trường", "Env")}</th>
                    <th>Owner / BO</th>
                    <th>{t("Trạng thái", "Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="mono font-medium">edge-lb-01</td>
                    <td className="mono">10.20.0.10</td>
                    <td>Production</td>
                    <td>quannt39</td>
                    <td>
                      <Status tone="ok">{t("Đang chạy", "Active")}</Status>
                    </td>
                  </tr>
                  <tr>
                    <td className="mono font-medium">core-api-01</td>
                    <td className="mono">10.20.10.21</td>
                    <td>Production</td>
                    <td>tuannv112</td>
                    <td>
                      <Status tone="ok">{t("Đang chạy", "Active")}</Status>
                    </td>
                  </tr>
                  <tr>
                    <td className="mono font-medium">pg-primary-01</td>
                    <td className="mono">10.20.30.11</td>
                    <td>Production</td>
                    <td>phuongpt16</td>
                    <td>
                      <Status tone="warn">{t("Bảo trì", "Maintenance")}</Status>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {tab === "map" && (
            <div className="lp-map-canvas">
              <div className="lp-map-zone">
                <span className="lp-map-zone__label mono">VPC-Production · 10.20.0.0/16</span>
                <div className="lp-map-grid">
                  <div className="lp-map-node">
                    <span className="lp-map-node__dot is-ok" />
                    <div>
                      <b>edge-lb-01</b>
                      <span className="mono">10.20.0.10 · :443</span>
                    </div>
                  </div>
                  <div className="lp-map-arrow mono">→ :8080</div>
                  <div className="lp-map-node">
                    <span className="lp-map-node__dot is-ok" />
                    <div>
                      <b>core-api-01</b>
                      <span className="mono">10.20.10.21 · 8 vCPU</span>
                    </div>
                  </div>
                  <div className="lp-map-arrow mono">→ :5432</div>
                  <div className="lp-map-node">
                    <span className="lp-map-node__dot is-ok" />
                    <div>
                      <b>pg-primary-01</b>
                      <span className="mono">10.20.30.11 · 32 GB</span>
                    </div>
                  </div>
                </div>
              </div>
              <p className="lp-muted text-[12px]">
                {t(
                  "Tự động dựng sơ đồ từ danh sách server, VPC, Security Group và quan hệ phụ thuộc; xuất PNG/SVG độ phân giải cao.",
                  "Auto-generated from servers, VPCs, Security Groups and dependencies; exports crisp PNG/SVG diagrams.",
                )}
              </p>
            </div>
          )}

          {tab === "office" && (
            <div className="lp-table-wrap">
              <div className="lp-mini-kpis">
                <div>
                  <span>{t("Thiết bị đang dùng", "Assigned devices")}</span>
                  <b>40</b>
                </div>
                <div>
                  <span>{t("IP văn phòng", "Office IPs")}</span>
                  <b>184 / 254</b>
                </div>
                <div>
                  <span>{t("Nghỉ việc chưa thu hồi IP", "Inactive unreleased")}</span>
                  <b className="text-warn">1</b>
                </div>
              </div>
              <table className="lp-mini-table">
                <thead>
                  <tr>
                    <th>{t("Mã TS", "Tag")}</th>
                    <th>{t("Thiết bị", "Device")}</th>
                    <th>{t("Người giữ", "Holder")}</th>
                    <th>{t("Trạng thái", "Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="mono font-medium">IT-LT-042</td>
                    <td>ThinkPad X1 Carbon Gen 12</td>
                    <td>thanghb</td>
                    <td>
                      <Status tone="ok">{t("Đang dùng", "In use")}</Status>
                    </td>
                  </tr>
                  <tr>
                    <td className="mono font-medium">IT-MN-118</td>
                    <td>Dell UltraSharp U2724D</td>
                    <td>tuantv54</td>
                    <td>
                      <Status tone="ok">{t("Đang dùng", "In use")}</Status>
                    </td>
                  </tr>
                  <tr>
                    <td className="mono font-medium">IT-LT-019</td>
                    <td>MacBook Pro 14 M3</td>
                    <td>—</td>
                    <td>
                      <Status tone="off">{t("Trong kho", "In stock")}</Status>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {tab === "vulns" && (
            <div className="lp-table-wrap">
              <div className="lp-mini-kpis">
                <div>
                  <span>{t("Nghiêm trọng / Cao", "Critical / High")}</span>
                  <b className="text-error">3</b>
                </div>
                <div>
                  <span>{t("Đang xử lý", "In progress")}</span>
                  <b>7</b>
                </div>
                <div>
                  <span>{t("Đã xác minh", "Verified")}</span>
                  <b className="text-ok">24</b>
                </div>
              </div>
              <table className="lp-mini-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>{t("Lỗ hổng", "Finding")}</th>
                    <th>{t("Mức độ", "Severity")}</th>
                    <th>{t("Trạng thái", "Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="mono font-medium">CORE-V-014</td>
                    <td>TLS 1.0/1.1 enabled on edge proxy</td>
                    <td>
                      <Status tone="error">{t("Cao", "High")}</Status>
                    </td>
                    <td>
                      <Status tone="warn">{t("Đang xử lý", "In progress")}</Status>
                    </td>
                  </tr>
                  <tr>
                    <td className="mono font-medium">PAY-V-008</td>
                    <td>Outdated OpenSSH on bastion</td>
                    <td>
                      <Status tone="warn">{t("Trung bình", "Medium")}</Status>
                    </td>
                    <td>
                      <Status tone="ok">{t("Đã xác minh", "Verified")}</Status>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const SAMPLE_ITEMS = [
  { name: "core-api-01", meta: "10.20.10.21 · Production · VM-401", owner: "quannt39", kind: "Server" },
  { name: "pg-primary-01", meta: "10.20.30.11 · Production · VM-405", owner: "tuannv112", kind: "Server" },
  { name: "api.infraplot.internal", meta: "SSL · expires in 42 days", owner: "phuongpt16", kind: "Domain" },
  { name: "IT-LT-042", meta: "ThinkPad X1 Carbon · 10.10.2.42", owner: "thanghb", kind: "Asset" },
];

function SearchSample() {
  const t = useT();
  const [query, setQuery] = useState("");
  const hits = SAMPLE_ITEMS.filter((item) => matches(query, item.name, item.meta, item.owner, item.kind));
  return (
    <div className="lp-widget">
      <div className="lp-search-input">
        <Icon name="search" size={14} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Thử gõ: 10.20, SSL, quannt39, ThinkPad…", "Try typing: 10.20, SSL, quannt39, ThinkPad…")}
          aria-label={t("Thử tìm kiếm", "Try searching")}
        />
        {query && (
          <button type="button" onClick={() => setQuery("")}>
            {t("Xóa", "Clear")}
          </button>
        )}
      </div>
      <div className="lp-search-list">
        {hits.map((item) => (
          <div key={item.name} className="lp-search-row">
            <div>
              <b className="mono">{item.name}</b>
              <span className="lp-muted">{item.meta}</span>
            </div>
            <span className="lp-tag">{item.kind}</span>
          </div>
        ))}
        {!hits.length && <p className="lp-muted py-3 text-center text-[13px]">{t("Không có kết quả khớp.", "No matching items.")}</p>}
      </div>
    </div>
  );
}

const IP_SLOTS: { ip: string; state: "used" | "free" | "warn"; holder: string }[] = [
  { ip: ".10", state: "used", holder: "edge-lb-01" },
  { ip: ".11", state: "used", holder: "core-api-01" },
  { ip: ".12", state: "free", holder: "" },
  { ip: ".13", state: "used", holder: "thanghb (PC)" },
  { ip: ".14", state: "warn", holder: "nv_cu (Inactive)" },
  { ip: ".15", state: "free", holder: "" },
  { ip: ".16", state: "used", holder: "pg-primary-01" },
  { ip: ".17", state: "free", holder: "" },
];

function IpamSample() {
  const t = useT();
  const [selected, setSelected] = useState(IP_SLOTS[4]!);
  return (
    <div className="lp-widget">
      <div className="lp-ip-grid">
        {IP_SLOTS.map((slot) => (
          <button
            key={slot.ip}
            type="button"
            onClick={() => setSelected(slot)}
            className={`lp-ip-cell is-${slot.state} ${selected.ip === slot.ip ? "is-selected" : ""}`}
          >
            <span className="mono">{slot.ip}</span>
          </button>
        ))}
      </div>
      <div className="lp-ip-info">
        <span className="mono font-medium">10.10.2{selected.ip}</span>
        <span className="lp-muted">
          {selected.state === "free"
            ? t("Còn trống — sẵn sàng cấp phát", "Available — ready to assign")
            : selected.state === "warn"
              ? t(`${selected.holder} · Nhân sự đã nghỉ chưa thu hồi IP`, `${selected.holder} · Inactive staff, unreleased IP`)
              : selected.holder}
        </span>
      </div>
    </div>
  );
}

function RbacShowcase() {
  const { lang } = useI18n();
  const roles =
    lang === "vi"
      ? [
          {
            badge: "Global",
            name: "Super Admin",
            desc: "Toàn quyền hệ thống, cấu hình SMTP/Email, sao lưu, nhật ký audit và quản lý tất cả vai trò.",
          },
          {
            badge: "Global",
            name: "Admin Dự án",
            desc: "Quản lý toàn bộ dự án, server, sơ đồ, lỗ hổng ATTT, gán Owner dự án. Không mặc định xem mật khẩu server.",
          },
          {
            badge: "Global",
            name: "Admin Văn phòng IT",
            desc: "Chuyên quản lý thiết bị PC/tài sản, kiểm kê, IP văn phòng và danh mục văn phòng. Tách biệt dữ liệu dự án.",
          },
          {
            badge: "Project",
            name: "Owner",
            desc: "Toàn quyền cập nhật, lưu trữ, quản lý thành viên/BO, server, sơ đồ, lỗ hổng và secrets trong dự án được giao.",
          },
          {
            badge: "Project",
            name: "BO Hạ tầng & BO Ứng dụng",
            desc: "Chỉnh sửa server, sơ đồ mạng, Cloud VPC, Firewall, Domain/SSL, lỗ hổng ATTT và secrets trong dự án.",
          },
          {
            badge: "Project",
            name: "Thành viên",
            desc: "Chỉ xem dữ liệu dự án được gán, xuất báo cáo và cập nhật tiến độ lỗ hổng được phân công.",
          },
        ]
      : [
          {
            badge: "Global",
            name: "Super Admin",
            desc: "Full system administration, SMTP mailboxes, backups, audit logs, and all global roles.",
          },
          {
            badge: "Global",
            name: "Project Admin",
            desc: "Manages all projects, servers, maps, vulnerabilities and project Owners. No default access to server secrets.",
          },
          {
            badge: "Global",
            name: "Office IT Admin",
            desc: "Dedicated to IT assets, inventories, office IPAM and office catalogs. Isolated from project data.",
          },
          {
            badge: "Project",
            name: "Owner",
            desc: "Full update and archive control, member/BO management, servers, maps, vulnerabilities and secrets in their project.",
          },
          {
            badge: "Project",
            name: "Infra BO & App BO",
            desc: "Edits servers, topology maps, Cloud VPCs, firewall rules, domains/SSL, vulnerabilities and secrets in their project.",
          },
          {
            badge: "Project",
            name: "Member",
            desc: "Read-only access scoped strictly to assigned projects, plus updating assigned vulnerability remediation.",
          },
        ];

  return (
    <div className="lp-grid-3">
      {roles.map((r) => (
        <article key={r.name} className="lp-card">
          <div className="lp-role-head">
            <h3>{r.name}</h3>
            <span className="lp-tag">{r.badge}</span>
          </div>
          <p className="lp-muted text-[13.5px] leading-relaxed">{r.desc}</p>
        </article>
      ))}
    </div>
  );
}

const SECURITY_ITEMS: Record<Lang, [IconName, string, string][]> = {
  vi: [
    ["lock", "Mã hóa toàn bộ DB (AES-256-GCM)", "Mã hóa từng cột dữ liệu trên PostgreSQL với AAD theo từng dòng, blind index HKDF và xoay khóa không gián đoạn."],
    ["shield", "2FA TOTP & Email OTP", "Hỗ trợ ứng dụng xác thực RFC 6238, mã khôi phục dùng một lần và tùy chọn mã OTP gửi qua email khi đăng nhập."],
    ["user", "Hồ sơ & Danh bạ liên kết", "Hover thẻ hồ sơ kiểu WikiHub toàn hệ thống, tự lọc dự án / server / thiết bị liên quan theo đúng quyền người xem."],
    ["list", "Nhật ký Audit chỉ đọc", "Ghi nhận đầy đủ trước/sau mọi thay đổi và lần xem mật khẩu — không thể sửa hay xóa từ ứng dụng."],
    ["database", "Sao lưu mã hóa hằng đêm", "Tự động sao lưu toàn bộ PostgreSQL kèm tệp đính kèm, xác minh toàn vẹn và khôi phục bằng một lệnh."],
    ["globe", "Email thông báo & Hộp thư duyệt", "Nhiều hộp thư SMTP theo admin, mẫu email đồng bộ màu chủ đề ứng dụng, hỗ trợ tắt thông báo cho từng tài khoản."],
  ],
  en: [
    ["lock", "Full At-Rest DB Encryption", "Application-layer AES-256-GCM across PostgreSQL columns with per-row AAD, HKDF blind indexes and safe key rotation."],
    ["shield", "2FA TOTP & Email OTP", "RFC 6238 authenticator apps, single-use recovery codes, and optional sign-in email OTP codes bound to the pending session."],
    ["user", "Directory Hover Profiles", "System-wide hover profile cards and detail drawers whose related projects, servers and devices strictly follow viewer RBAC."],
    ["list", "Append-Only Audit Log", "Records before/after diffs for every mutation and secret reveal — immutable from inside the application."],
    ["database", "Nightly Encrypted Backups", "Automated verified backups of PostgreSQL and attachments with single-command restore."],
    ["globe", "Theme-Matched Email & Inbox", "Admin-owned SMTP mailboxes, theme-aware corporate-safe HTML templates, account request inbox and per-user email mute."],
  ],
};

function SecurityGrid() {
  const { lang } = useI18n();
  return (
    <div className="lp-grid-3">
      {SECURITY_ITEMS[lang].map(([icon, title, desc]) => (
        <article key={title} className="lp-card">
          <span className="lp-card__icon">
            <Icon name={icon} size={15} />
          </span>
          <h3 className="mt-3">{title}</h3>
          <p className="lp-muted mt-1.5 text-[13.5px] leading-relaxed">{desc}</p>
        </article>
      ))}
    </div>
  );
}

const DOCKER_CMD = `git clone https://github.com/QuanBlue/infraplot.git
cd infraplot/deploy
./setup.sh && docker compose up -d`;

function InstallPanel() {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await copyText(DOCKER_CMD);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="lp-install">
      <div>
        <span className="lp-eyebrow">{t("Triển khai trong 2 phút", "Up and running in 2 minutes")}</span>
        <h2>{t("Tự host trên máy chủ nội bộ bằng Docker Compose", "Self-host on your own server with Docker Compose")}</h2>
        <p className="lp-muted mt-2">
          {t(
            "Chỉ cần Docker và một cổng HTTPS. Toàn bộ khóa mã hóa, chứng chỉ và tài khoản Super Admin được khởi tạo tự động.",
            "All you need is Docker and one HTTPS port. Encryption keys, TLS certificates and the initial Super Admin are generated automatically.",
          )}
        </p>
        <div className="mt-5 flex flex-wrap gap-2.5">
          <a className="lp-btn lp-btn--primary" href={RELEASES} target="_blank" rel="noreferrer">
            {t("Tải bản Release mới nhất", "Download latest release")}
            <Icon name="right" size={14} />
          </a>
          <a className="lp-btn lp-btn--outline" href={WIKI} target="_blank" rel="noreferrer">
            {t("Đọc tài liệu Wiki", "Read the Wiki")}
          </a>
        </div>
      </div>
      <div className="lp-terminal">
        <div className="lp-terminal__bar">
          <span className="mono">docker-compose · deploy</span>
          <button type="button" onClick={copy}>
            <Icon name={copied ? "check" : "copy"} size={13} />
            {copied ? t("Đã sao chép", "Copied") : t("Sao chép", "Copy")}
          </button>
        </div>
        <pre className="mono">{DOCKER_CMD}</pre>
      </div>
    </div>
  );
}

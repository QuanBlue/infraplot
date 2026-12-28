import { useContext, useEffect, useRef, useState } from "react";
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
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const watch = new IntersectionObserver(([entry]) => entry?.isIntersecting && setSeen(true), { threshold: 0.15 });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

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
      {/* Sticky Minimal Navbar */}
      <header className="lp-nav">
        <div className="lp-container lp-nav__inner">
          <Link to="/" className="lp-brand">
            <Logo size={22} />
            <span>InfraPlot</span>
          </Link>
          <nav className="lp-nav__links" aria-label={t("Điều hướng", "Navigation")}>
            <a href="#features">{t("Tính năng", "Features")}</a>
            <a href="#map">{t("Server Map", "Server Map")}</a>
            <a href="#security">{t("Bảo mật", "Security")}</a>
            <a href="#install">{t("Tự cài đặt", "Self-host")}</a>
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
                {t("Tải bản phát hành", "Latest release")}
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

      {/* Centered Hero */}
      <section className="lp-hero">
        <div className="lp-hero__grid" aria-hidden="true" />
        <div className="lp-container lp-hero__content">
          <span className="lp-badge">
            <span className="lp-badge__dot" />
            {t("Self-hosted · Một binary Rust & PostgreSQL · Mã nguồn mở", "Self-hosted · Single Rust binary & PostgreSQL · Open Source")}
          </span>
          <h1 className="lp-hero__title">
            {t("Vẽ rõ hạ tầng.", "Map your infrastructure.")}
            <br />
            <span className="lp-hero__muted">{t("Nắm chắc từng server.", "Know every server.")}</span>
          </h1>
          <p className="lp-hero__sub">
            {t(
              "Một không gian duy nhất quản lý server, Cloud & VPC, Security Group, tên miền/SSL, IP văn phòng, thiết bị IT và tự động sinh sơ đồ hạ tầng theo dự án — mã hóa toàn bộ dữ liệu PostgreSQL ở lớp ứng dụng.",
              "One clean workspace for servers, Cloud VPCs & Security Groups, domains & SSL, office IPAM, IT assets, and auto-generated topology maps — with full application-layer AES-256-GCM PostgreSQL encryption.",
            )}
          </p>
          <div className="lp-hero__cta">
            {staticSite ? (
              <>
                <a className="lp-btn lp-btn--primary lp-btn--lg" href="#install">
                  {t("Triển khai với Docker", "Deploy with Docker")}
                  <Icon name="right" size={16} />
                </a>
                <a className="lp-btn lp-btn--outline lp-btn--lg" href={RELEASES} target="_blank" rel="noreferrer">
                  {t("Xem bản Release", "View releases")}
                </a>
              </>
            ) : (
              <>
                <Link className="lp-btn lp-btn--primary lp-btn--lg" to={signedIn ? "/overview" : "/login"}>
                  {signedIn ? t("Mở InfraPlot", "Open InfraPlot") : t("Đăng nhập ứng dụng", "Sign in to app")}
                  <Icon name="right" size={16} />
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
          <div className="lp-stats">
            <div>
              <b>1 binary</b>
              <span>{t("Rust + React nhúng sẵn", "Rust + embedded React")}</span>
            </div>
            <div>
              <b>Cloud & Map</b>
              <span>{t("VPC, SG & tự sinh sơ đồ", "VPC, SGs & auto-gen maps")}</span>
            </div>
            <div>
              <b>RBAC + 2FA</b>
              <span>{t("Phân quyền dự án & TOTP", "Project RBAC & TOTP")}</span>
            </div>
            <div>
              <b>AES-256-GCM</b>
              <span>{t("Mã hóa toàn bộ DB & sao lưu", "Encrypted DB at rest & backups")}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Bento Features Section */}
      <section id="features" className="lp-section">
        <div className="lp-container">
          <div className="lp-section__head">
            <span className="lp-eyebrow">{t("Tính năng cốt lõi", "Core capabilities")}</span>
            <h2>{t("Mọi thứ nhóm vận hành cần, không thừa một nút bấm", "Everything an ops team needs, zero bloat")}</h2>
            <p>
              {t(
                "Thiết kế tối giản cho tốc độ nhập liệu và tra cứu hằng ngày. Thử tương tác trực tiếp ngay bên dưới.",
                "Minimalist by design for fast daily lookups and updates. Try the live previews below.",
              )}
            </p>
          </div>

          <div className="lp-bento">
            <article className="lp-card lp-card--wide">
              <div className="lp-card__head">
                <span className="lp-card__icon"><Icon name="search" size={16} /></span>
                <div>
                  <h3>{t("Tìm kiếm tức thì (⌘K)", "Instant global search (⌘K)")}</h3>
                  <p>{t("Tìm theo tên server, IP, VMID, dự án hoặc người phụ trách. Gõ thử vào ô dưới đây.", "Find by hostname, IP, VMID, project, or owner. Try typing below.")}</p>
                </div>
              </div>
              <SearchSample />
            </article>

            <article className="lp-card">
              <div className="lp-card__head">
                <span className="lp-card__icon"><Icon name="globe" size={16} /></span>
                <div>
                  <h3>{t("IPAM trực quan", "Visual IPAM")}</h3>
                  <p>{t("Nhìn là thấy IP trống. Database từ chối cấp trùng địa chỉ.", "Spot open slots at a glance. Duplicate IPs are rejected at the DB level.")}</p>
                </div>
              </div>
              <IpSample />
            </article>

            <article className="lp-card">
              <div className="lp-card__head">
                <span className="lp-card__icon"><Icon name="warning" size={16} /></span>
                <div>
                  <h3>{t("Cảnh báo việc cần xử lý", "Proactive triage")}</h3>
                  <p>{t("Tự động gom server quá hạn rà soát, thiếu port hoặc owner đã nghỉ.", "Automatically flags overdue reviews, undeclared ports, and inactive owners.")}</p>
                </div>
              </div>
              <div className="lp-sample-list">
                <div className="lp-sample-row">
                  <div>
                    <b>pay-db-01</b>
                    <span className="mono lp-muted block text-xs">10.20.14.21</span>
                  </div>
                  <Status tone="warn">{t("Quá hạn rà soát", "Review overdue")}</Status>
                </div>
                <div className="lp-sample-row">
                  <div>
                    <b>wms-app-02</b>
                    <span className="mono lp-muted block text-xs">10.20.20.42</span>
                  </div>
                  <Status tone="warn">{t("Chưa khai báo port", "No ports")}</Status>
                </div>
                <div className="lp-sample-row">
                  <div>
                    <b>portal-web-01</b>
                    <span className="mono lp-muted block text-xs">10.20.20.21</span>
                  </div>
                  <Status tone="ok">{t("Đang chạy", "Active")}</Status>
                </div>
              </div>
            </article>

            <article className="lp-card">
              <div className="lp-card__head">
                <span className="lp-card__icon"><Icon name="server" size={16} /></span>
                <div>
                  <h3>{t("Nhập liệu nhanh gọn", "Fast server entry")}</h3>
                  <p>{t("Một trang duy nhất, giữ lại dự án, owner và BO khi thêm tiếp server mới.", "Single-page form that remembers project, owner, and BO between entries.")}</p>
                </div>
              </div>
              <FormSample />
            </article>

            <article className="lp-card">
              <div className="lp-card__head">
                <span className="lp-card__icon"><Icon name="report" size={16} /></span>
                <div>
                  <h3>{t("Báo cáo & Tài sản IT", "Reports & IT Assets")}</h3>
                  <p>{t("Chọn cột, lọc, lưu mẫu xuất Excel/CSV. Theo dõi bàn giao thiết bị và tem QR.", "Pick columns, save Excel/CSV templates, track device handovers and QR labels.")}</p>
                </div>
              </div>
              <div className="lp-sample-list">
                <div className="lp-sample-row">
                  <span>{t("Server theo dự án", "Servers by project")}</span>
                  <span className="lp-tag">Excel</span>
                </div>
                <div className="lp-sample-row">
                  <span>{t("Thiết bị theo phòng ban", "Devices by department")}</span>
                  <span className="lp-tag">CSV</span>
                </div>
                <div className="lp-sample-row">
                  <span>{t("Tem QR kiểm kê tài sản", "QR inventory labels")}</span>
                  <span className="lp-tag">A4 Print</span>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* Interactive Server Map Showcase */}
      <MapSection />

      {/* Security & RBAC Section */}
      <Security />

      {/* Self-Host Install Section */}
      <Install signedIn={signedIn} staticSite={staticSite} />

      {/* Minimal Footer */}
      <footer className="lp-footer">
        <div className="lp-container lp-footer__inner">
          <span className="lp-brand">
            <Logo size={18} />
            <span>InfraPlot</span>
          </span>
          <span className="lp-muted">
            {t("Phần mềm mã nguồn mở theo giấy phép Apache 2.0.", "Open-source software under the Apache 2.0 license.")}{" "}
            <a className="lp-link" href={SOURCE} target="_blank" rel="noreferrer">
              GitHub
            </a>
            {" · "}
            <a className="lp-link" href={WIKI} target="_blank" rel="noreferrer">
              Wiki
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}

const SAMPLES: Record<Lang, readonly (readonly [string, string, string, string])[]> = {
  vi: [
    ["portal-web-01", "10.20.20.21", "Cổng khách hàng", "Trần Thu Hà"],
    ["portal-db-01", "10.20.30.11", "Cổng khách hàng", "Trần Thu Hà"],
    ["wms-app-01", "10.20.20.41", "Kho vận", "Đỗ Khánh Linh"],
    ["wms-db-01", "10.20.30.14", "Kho vận", "Đỗ Khánh Linh"],
    ["pay-app-01", "10.20.20.52", "Thanh toán", "Vũ Đức Mạnh"],
  ],
  en: [
    ["portal-web-01", "10.20.20.21", "Customer Portal", "Alex Rivera"],
    ["portal-db-01", "10.20.30.11", "Customer Portal", "Alex Rivera"],
    ["wms-app-01", "10.20.20.41", "Warehouse", "Jordan Lee"],
    ["wms-db-01", "10.20.30.14", "Warehouse", "Jordan Lee"],
    ["pay-app-01", "10.20.20.52", "Payments", "Sam Patel"],
  ],
};
const WORDS: Record<Lang, string[]> = {
  vi: ["10.20.30", "kho van", "tran thu", "app-01"],
  en: ["10.20.30", "warehouse", "rivera", "app-01"],
};

function SearchSample() {
  const { lang, t } = useI18n();
  const [text, setText] = useState(() => (still() ? "app" : ""));
  const [own, setOwn] = useState(still);
  useEffect(() => {
    if (own) return;
    const words = WORDS[lang];
    let word = 0;
    let size = 0;
    let pause = 0;
    let step = 1;
    const timer = setInterval(() => {
      if (document.hidden || pause-- > 0) return;
      const full = words[word % words.length] ?? "";
      size += step;
      setText(full.slice(0, size));
      if (size === full.length) {
        step = -1;
        pause = 22;
      } else if (size === 0) {
        step = 1;
        word += 1;
        pause = 5;
      }
    }, 85);
    return () => clearInterval(timer);
  }, [own, lang]);
  const found = SAMPLES[lang].filter((row) => matches(text, ...row)).slice(0, 3);
  return (
    <div className="lp-search-box">
      <label className="lp-search-input">
        <Icon name="search" size={15} />
        <input
          type="search"
          aria-label={t("Thử tìm server mẫu", "Try searching sample servers")}
          placeholder={t("Gõ tên, IP hoặc dự án...", "Type name, IP, or project...")}
          value={text}
          onFocus={() => {
            if (!own) setText("");
            setOwn(true);
          }}
          onChange={(event) => setText(event.target.value)}
        />
        <span className="lp-kbd">⌘K</span>
      </label>
      <div className="lp-sample-list">
        {found.map(([name, ip, project]) => (
          <div key={name} className="lp-sample-row lp-in">
            <span className="flex min-w-0 items-center gap-2 truncate">
              <Icon name="server" size={14} className="text-muted" />
              <b>{name}</b>
              <span className="lp-muted truncate">{project}</span>
            </span>
            <span className="mono lp-muted">{ip}</span>
          </div>
        ))}
        {!found.length && <p className="py-2 text-center text-muted">{t("Không có server mẫu nào khớp.", "No sample servers match.")}</p>}
      </div>
    </div>
  );
}

function FormSample() {
  const t = useT();
  const [count, setCount] = useState(1);
  const [ref, seen] = useSeen<HTMLDivElement>();
  useEffect(() => {
    if (!seen || still()) return;
    const timer = setInterval(() => !document.hidden && setCount((value) => (value % 3) + 1), 2600);
    return () => clearInterval(timer);
  }, [seen]);
  return (
    <div ref={ref} className="lp-sample-list">
      <div className="lp-sample-row">
        <span className="lp-muted">{t("Dự án", "Project")}</span>
        <span>{t("Cổng khách hàng", "Customer Portal")}</span>
      </div>
      <div className="lp-sample-row">
        <span className="lp-muted">Owner</span>
        <span>{t("Trần Thu Hà", "Alex Rivera")}</span>
      </div>
      <div className="lp-sample-row">
        <span className="lp-muted">{t("Tên, IP", "Name, IP")}</span>
        <span key={count} className="mono lp-in font-medium">
          portal-app-0{count} · 10.20.20.{23 + count}
        </span>
      </div>
    </div>
  );
}

const TAKEN = new Set([0, 1, 2, 4, 5, 6, 7, 9, 11, 12, 13, 14, 16, 17, 20, 22, 23, 24, 27, 28, 30, 31, 33, 34]);

function IpSample() {
  const t = useT();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const [mine, setMine] = useState<number | null>(null);
  const free = Array.from({ length: 36 }, (_, index) => index).filter((index) => !TAKEN.has(index));
  const pick = mine ?? free[0] ?? 0;
  return (
    <div ref={ref}>
      <div className={`lp-ips ${seen ? "is-seen" : ""}`}>
        {Array.from({ length: 36 }, (_, index) => {
          const taken = TAKEN.has(index);
          return (
            <button
              key={index}
              type="button"
              disabled={taken}
              style={{ "--i": index } as React.CSSProperties}
              className={`${taken ? "is-used" : ""} ${index === pick ? "is-mine" : ""}`}
              aria-label={`10.20.20.${40 + index}, ${taken ? t("đang dùng", "in use") : t("còn trống", "available")}`}
              onClick={() => setMine(index)}
            />
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-2 pt-3 text-xs">
        <span className="lp-muted">{t("10.20.20.0/24 · chọn ô trống", "10.20.20.0/24 · pick a free slot")}</span>
        <span key={pick} className="mono lp-in font-semibold">
          10.20.20.{40 + pick}
        </span>
      </div>
    </div>
  );
}

type Block = [id: string, x: number, y: number, name: string, detail: string, icon: IconName, notes: string];
const BLOCKS: Record<Lang, Block[]> = {
  vi: [
    ["net", 20, 190, "Internet", "2 đường", "globe", "Đường chính và đường dự phòng, kèm IP public và số liên hệ khi mất mạng."],
    ["fw", 190, 190, "Firewall", "203.0.113.10", "shield", "Chỉ mở 443 từ ngoài vào. Quản trị đi qua VPN."],
    ["lb", 360, 190, "Load balancer", "10.20.10.5", "balance", "Chia tải cho hai web server, tự bỏ server hỏng."],
    ["web1", 550, 100, "portal-web-01", "10.20.20.21", "server", "Web server của Cổng khách hàng. Owner: Trần Thu Hà."],
    ["web2", 550, 280, "portal-web-02", "10.20.20.22", "server", "Bản song song của portal-web-01."],
    ["db", 750, 190, "portal-db-01", "10.20.30.11", "database", "PostgreSQL. Chỉ hai web server được kết nối."],
  ],
  en: [
    ["net", 20, 190, "Internet", "2 links", "globe", "Primary and backup links, with public IPs and ISP support contacts."],
    ["fw", 190, 190, "Firewall", "203.0.113.10", "shield", "Only port 443 open externally. Administration goes through VPN."],
    ["lb", 360, 190, "Load balancer", "10.20.10.5", "balance", "Balances traffic across both web servers and drops unhealthy nodes."],
    ["web1", 550, 100, "portal-web-01", "10.20.20.21", "server", "Web server for Customer Portal. Owner: Alex Rivera."],
    ["web2", 550, 280, "portal-web-02", "10.20.20.22", "server", "Active replica of portal-web-01."],
    ["db", 750, 190, "portal-db-01", "10.20.30.11", "database", "PostgreSQL. Accessible only from the two web servers."],
  ],
};
const LINES: [path: string, label: string, x: number, y: number][] = [
  ["M160 216H190", "", 0, 0],
  ["M330 216H360", "443", 345, 204],
  ["M500 216H525V126H550", "8080", 527, 116],
  ["M500 216H525V306H550", "8080", 527, 324],
  ["M690 126H725V216H750", "5432", 728, 116],
  ["M690 306H725V216", "5432", 728, 324],
];

function MapSection() {
  const { lang, t } = useI18n();
  const [ref, seen] = useSeen<HTMLElement>();
  const [chosen, setChosen] = useState("lb");
  const blocks = BLOCKS[lang];
  const block = blocks.find(([id]) => id === chosen);
  return (
    <section id="map" ref={ref} className="lp-section lp-section--tinted">
      <div className="lp-container">
        <div className="lp-section__head">
          <span className="lp-eyebrow">Server Map</span>
          <h2>{t("Sơ đồ hạ tầng nối trực tiếp với dữ liệu thật", "Live diagrams linked to real inventory")}</h2>
          <p>
            {t(
              "Kéo server, database, cache, object storage vào vùng vẽ. Khi IP hay trạng thái đổi, sơ đồ tự cập nhật. Mỗi lần lưu tạo một phiên bản lịch sử và xuất PNG/PDF.",
              "Drag servers, databases, caches, and object storage onto the canvas. When an IP or status changes, diagrams update automatically with full version history and PNG/PDF export.",
            )}
          </p>
        </div>
        <div className="lp-map-frame">
          <div className="overflow-x-auto">
            <svg
              className={`lp-map ${seen ? "is-seen" : ""}`}
              viewBox="0 0 910 390"
              role="group"
              aria-label={t("Sơ đồ mẫu của dự án Cổng khách hàng", "Sample diagram for Customer Portal project")}
            >
              <g className="lp-zones">
                <rect x="345" y="20" width="170" height="350" rx="8" />
                <text x="357" y="42">DMZ 10.20.10.0/24</text>
                <rect x="535" y="20" width="170" height="350" rx="8" />
                <text x="547" y="42">LAN 10.20.20.0/24</text>
                <rect x="735" y="20" width="170" height="350" rx="8" />
                <text x="747" y="42">DB 10.20.30.0/24</text>
              </g>
              {LINES.map(([path, label, x, y], index) => (
                <g key={path} style={{ "--i": index } as React.CSSProperties}>
                  <path className="lp-line" d={path} pathLength={1} />
                  {label && (
                    <text className="lp-port" x={x} y={y}>
                      {label}
                    </text>
                  )}
                </g>
              ))}
              {seen &&
                !still() &&
                ["M160 216H525V126H725V216H750", "M160 216H525V306H725V216H750"].map((path, index) => (
                  <circle key={path} r="3.5" className="lp-packet">
                    <animateMotion dur="4.4s" begin={`${1.6 + index * 2.2}s`} repeatCount="indefinite" path={path} />
                  </circle>
                ))}
              {blocks.map(([id, x, y, name, detail, icon], index) => (
                <g key={id} style={{ "--i": index } as React.CSSProperties} className={`lp-block ${chosen === id ? "is-active" : ""}`}>
                  <foreignObject x={x} y={y} width="144" height="54">
                    <button type="button" aria-pressed={chosen === id} onClick={() => setChosen(id)} onMouseEnter={() => setChosen(id)}>
                      <Icon name={icon} size={15} />
                      <span>
                        <b>{name}</b>
                        <span className="mono">{detail}</span>
                      </span>
                    </button>
                  </foreignObject>
                </g>
              ))}
            </svg>
          </div>
          <div className="lp-map-caption">
            <span className="lp-tag">{block?.[3]}</span>
            <p key={chosen} className="lp-in" aria-live="polite">
              {block?.[6]}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

const SAFETY: Record<Lang, [IconName, string, string][]> = {
  vi: [
    ["shield", "Xác thực hai lớp (2FA)", "TOTP chuẩn RFC 6238 cùng mã khôi phục khi mất thiết bị."],
    ["user", "Phân quyền theo dự án", "Super Admin quản lý toàn hệ thống; mỗi dự án có Admin dự án và Thành viên riêng."],
    ["lock", "Mã hóa toàn bộ DB (AES-256-GCM)", "Mã hóa 128 cột trên 36 bảng PostgreSQL với AAD theo từng dòng, blind index HKDF và xoay khóa an toàn."],
    ["list", "Nhật ký chỉ đọc", "Lưu mọi thay đổi trước và sau — không thể sửa hay xóa từ ứng dụng."],
    ["database", "Sao lưu mã hóa hằng đêm", "Tự động sao lưu toàn bộ dữ liệu, xác minh toàn vẹn và khôi phục bằng một lệnh."],
    ["home", "100% Self-hosted", "Chạy hoàn toàn trên máy chủ nội bộ, không phụ thuộc dịch vụ đám mây bên ngoài."],
  ],
  en: [
    ["shield", "Two-factor authentication", "Standard RFC 6238 TOTP with recovery codes if a device is lost."],
    ["user", "Per-project RBAC", "Super Admins manage the app; each project has its own Project Admins and read-only Members."],
    ["lock", "Full At-Rest DB Encryption", "AES-256-GCM across 128 columns in 36 PostgreSQL tables with per-row AAD binding, HKDF blind indexes, and key rotation."],
    ["list", "Append-only audit log", "Tracks who changed what with before/after values—immutable from the app."],
    ["database", "Nightly encrypted backups", "Automatic full backups verified after writing and restorable with one command."],
    ["home", "100% Self-hosted", "Runs entirely on your own server with zero external cloud dependencies."],
  ],
};

function Security() {
  const { lang, t } = useI18n();
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <section id="security" ref={ref} className={`lp-section lp-reveal ${seen ? "is-seen" : ""}`}>
      <div className="lp-container">
        <div className="lp-section__head">
          <span className="lp-eyebrow">{t("Bảo mật & Phân quyền", "Security & Access")}</span>
          <h2>{t("Thông tin hạ tầng cần được giữ kỹ", "Built for sensitive infrastructure data")}</h2>
        </div>
        <div className="lp-sec-grid">
          {SAFETY[lang].map(([icon, title, text], index) => (
            <div key={title} className="lp-sec-item" style={{ "--i": index } as React.CSSProperties}>
              <span className="lp-card__icon">
                <Icon name={icon} size={17} />
              </span>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const COMMANDS = `mkdir infraplot && cd infraplot
for f in docker-compose.yml Caddyfile setup.sh restore.sh .example.env; do
  curl -fsSLO "https://raw.githubusercontent.com/QuanBlue/infraplot/main/deploy/$f"
done
sh setup.sh infraplot.example.internal
docker compose up -d`;

function Install({ signedIn, staticSite }: { signedIn: boolean; staticSite: boolean }) {
  const t = useT();
  const [ref, seen] = useSeen<HTMLElement>();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!(await copyText(COMMANDS))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section id="install" ref={ref} className={`lp-section lp-section--tinted lp-reveal ${seen ? "is-seen" : ""}`}>
      <div className="lp-container">
        <div className="lp-install-box">
          <div className="lp-install-box__copy">
            <span className="lp-eyebrow">{t("Triển khai nhanh", "Quick deploy")}</span>
            <h2>{t("Tự cài trên máy chủ của bạn trong 2 phút", "Self-host on your server in 2 minutes")}</h2>
            <p>
              {t(
                "Chỉ cần Docker Compose và một tên miền nội bộ. Toàn bộ backend Rust, giao diện React và Caddy HTTPS được đóng gói sẵn.",
                "All you need is Docker Compose and an internal hostname. Rust backend, React UI, and Caddy HTTPS are ready out of the box.",
              )}
            </p>
            <div className="flex flex-wrap gap-2.5 pt-2">
              {staticSite ? (
                <>
                  <a className="lp-btn lp-btn--primary" href={WIKI} target="_blank" rel="noreferrer">
                    {t("Đọc tài liệu Wiki", "Read the Wiki")}
                    <Icon name="right" size={14} />
                  </a>
                  <a className="lp-btn lp-btn--outline" href={RELEASES} target="_blank" rel="noreferrer">
                    {t("Tải bản phát hành", "Latest release")}
                  </a>
                </>
              ) : (
                <>
                  <Link className="lp-btn lp-btn--primary" to={signedIn ? "/overview" : "/login"}>
                    {signedIn ? t("Vào ứng dụng", "Open app") : t("Đăng nhập", "Sign in")}
                    <Icon name="right" size={14} />
                  </Link>
                  <a className="lp-btn lp-btn--outline" href={WIKI} target="_blank" rel="noreferrer">
                    {t("Đọc tài liệu Wiki", "Read the Wiki")}
                  </a>
                </>
              )}
            </div>
          </div>
          <div className="lp-terminal">
            <div className="lp-terminal__bar">
              <span className="lp-terminal__dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span className="mono text-xs">bash</span>
              <button type="button" className="lp-terminal__copy" onClick={copy} aria-label={t("Sao chép lệnh", "Copy commands")}>
                <Icon name={copied ? "check" : "copy"} size={13} />
                <span>{copied ? t("Đã chép", "Copied") : t("Sao chép", "Copy")}</span>
              </button>
            </div>
            <pre className="mono">
              {COMMANDS.split("\n").map((line) => (
                <span key={line} className="block">
                  <i aria-hidden="true">$ </i>
                  {line}
                </span>
              ))}
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}

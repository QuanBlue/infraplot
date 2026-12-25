import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Icon, type IconName, Logo } from "../components/Icon";
import { Status } from "../components/ui";
import { matches } from "../lib/format";
import { switchTheme } from "../lib/store";
import { MeContext } from "../me";
import "../styles/landing.css";

const SOURCE = "https://github.com/QuanBlue/infraplot";
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether the element has been on screen, so drawings start when someone can see them. */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const watch = new IntersectionObserver(([entry]) => entry?.isIntersecting && setSeen(true), { threshold: 0.2 });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

export function Landing() {
  const signedIn = !!useContext(MeContext);
  const enter = (
    <Link className="landing-cta" to={signedIn ? "/overview" : "/login"}>
      {signedIn ? "Vào InfraPlot" : "Đăng nhập"}
      <Icon name="right" size={16} className="landing-cta__arrow" />
    </Link>
  );
  return (
    <div className="landing">
      <div className="landing-top">
        <section className="landing-hero">
          <div className="flex items-center gap-2.5">
            <Logo size={26} />
            <b className="flex-1">InfraPlot</b>
            <button
              type="button"
              className="landing-link"
              onClick={(event) => {
                const dark = document.documentElement.classList.contains("theme-dark");
                switchTheme(dark ? "light" : "dark", { x: event.clientX, y: event.clientY });
              }}
            >
              Đổi nền sáng, tối
            </button>
          </div>
          <div className="landing-hero__text">
            <h1>
              <span>Vẽ rõ hạ tầng.</span> <span>Nắm chắc từng server.</span>
            </h1>
            <p>Một nơi ghi server, IP, port, người phụ trách và sơ đồ của từng dự án. Nhóm IT cập nhật, đội dự án xem đúng phần của mình.</p>
            {enter}
          </div>
          <p className="landing-hero__foot">Chưa có tài khoản hoặc quên mật khẩu? Nhờ quản trị viên InfraPlot của công ty bạn.</p>
        </section>
        <main className="landing-tasks">
          <Task title="Tìm server" text="Theo tên, IP, VMID, dự án hoặc owner. Gõ thử vào ô bên cạnh.">
            <SearchSample />
          </Task>
          <Task title="Thêm server" text="Một trang duy nhất. Giữ lại dự án, owner và BO khi thêm tiếp.">
            <FormSample />
          </Task>
          <Task title="Tìm IP trống" text="Nhìn là thấy chỗ trống. Hai server không thể nhận trùng một IP.">
            <IpSample />
          </Task>
          <Task title="Biết việc cần làm" text="Tự nhắc server quá hạn rà soát, thiếu port hoặc owner đã nghỉ.">
            <div className="sample-row">
              <b>pay-db-01</b>
              <Status tone="warn">Quá hạn rà soát</Status>
            </div>
            <div className="sample-row">
              <b>wms-app-02</b>
              <Status tone="warn">Chưa khai báo port</Status>
            </div>
          </Task>
          <Task title="Xuất báo cáo" text="Chọn cột, đổi tên và thứ tự, lưu thành mẫu dùng lại.">
            <div className="sample-row">
              <span>Server theo dự án</span>
              <span className="landing-muted">Excel</span>
            </div>
            <div className="sample-row">
              <span>Thiết bị theo người giữ</span>
              <span className="landing-muted">CSV</span>
            </div>
          </Task>
        </main>
      </div>
      <MapSection />
      <Security />
      <Install enter={enter} />
      <footer className="landing-foot">
        <span className="flex items-center gap-2">
          <Logo size={18} /> InfraPlot
        </span>
        <span>
          Phần mềm mã nguồn mở, giấy phép Apache 2.0.{" "}
          <a className="landing-link" href={SOURCE} rel="noreferrer">
            Xem mã nguồn
          </a>
        </span>
      </footer>
    </div>
  );
}

function Task({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="landing-task">
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      <div>{children}</div>
    </div>
  );
}

const SAMPLES = [
  ["portal-web-01", "10.20.20.21", "Cổng khách hàng", "Trần Thu Hà"],
  ["portal-db-01", "10.20.30.11", "Cổng khách hàng", "Trần Thu Hà"],
  ["wms-app-01", "10.20.20.41", "Kho vận", "Đỗ Khánh Linh"],
  ["wms-db-01", "10.20.30.14", "Kho vận", "Đỗ Khánh Linh"],
  ["pay-app-01", "10.20.20.52", "Thanh toán", "Vũ Đức Mạnh"],
] as const;
const WORDS = ["10.20.30", "kho van", "tran thu", "app-01"];

/** Types by itself until someone takes over. */
function SearchSample() {
  const [text, setText] = useState(() => (still() ? "app" : ""));
  const [own, setOwn] = useState(still);
  useEffect(() => {
    if (own) return;
    let word = 0;
    let size = 0;
    let pause = 0;
    let step = 1;
    const timer = setInterval(() => {
      if (document.hidden || pause-- > 0) return;
      const full = WORDS[word % WORDS.length] ?? "";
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
    }, 90);
    return () => clearInterval(timer);
  }, [own]);
  const found = SAMPLES.filter((row) => matches(text, ...row)).slice(0, 2);
  return (
    <div className="min-h-[122px]">
      <label className="landing-search">
        <Icon name="search" size={16} />
        <input
          type="search"
          aria-label="Thử tìm server mẫu"
          value={text}
          onFocus={() => {
            if (!own) setText("");
            setOwn(true);
          }}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {found.map(([name, ip, project]) => (
        <div key={name} className="sample-row landing-in">
          <span className="min-w-0 truncate">
            <b>{name}</b> <span className="landing-muted">{project}</span>
          </span>
          <span className="mono">{ip}</span>
        </div>
      ))}
      {!found.length && <p className="pt-2">Không có server mẫu nào khớp.</p>}
    </div>
  );
}

function FormSample() {
  const [count, setCount] = useState(1);
  const [ref, seen] = useSeen<HTMLDivElement>();
  useEffect(() => {
    if (!seen || still()) return;
    const timer = setInterval(() => !document.hidden && setCount((value) => (value % 3) + 1), 2600);
    return () => clearInterval(timer);
  }, [seen]);
  return (
    <div ref={ref}>
      <div className="sample-row">
        <span className="landing-muted">Dự án, owner</span>
        <span>Cổng khách hàng, Trần Thu Hà</span>
      </div>
      <div className="sample-row">
        <span className="landing-muted">Tên, IP</span>
        <span key={count} className="mono landing-in">
          portal-app-0{count}, 10.20.20.{23 + count}
        </span>
      </div>
    </div>
  );
}

const TAKEN = new Set([0, 1, 2, 4, 5, 6, 7, 9, 11, 12, 13, 14, 16, 17, 20, 22, 23, 24, 27, 28, 30, 31, 33, 34]);

function IpSample() {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const [mine, setMine] = useState<number | null>(null);
  const free = Array.from({ length: 36 }, (_, index) => index).filter((index) => !TAKEN.has(index));
  const pick = mine ?? free[0] ?? 0;
  return (
    <div ref={ref}>
      <div className={`landing-ips ${seen ? "is-seen" : ""}`}>
        {Array.from({ length: 36 }, (_, index) => {
          const taken = TAKEN.has(index);
          return (
            <button
              key={index}
              type="button"
              disabled={taken}
              style={{ "--i": index } as React.CSSProperties}
              className={`${taken ? "is-used" : ""} ${index === pick ? "is-mine" : ""}`}
              aria-label={`10.20.20.${40 + index}, ${taken ? "đang dùng" : "còn trống"}`}
              onClick={() => setMine(index)}
            />
          );
        })}
      </div>
      <div className="flex justify-between gap-4 pt-2">
        <span className="landing-muted">10.20.20.0/24, chọn ô trống</span>
        <span key={pick} className="mono landing-in text-accent">
          10.20.20.{40 + pick}
        </span>
      </div>
    </div>
  );
}

type Block = [id: string, x: number, y: number, name: string, detail: string, icon: IconName, notes: string];
const BLOCKS: Block[] = [
  ["net", 20, 190, "Internet", "2 đường", "globe", "Đường chính và đường dự phòng, kèm IP public và số liên hệ khi mất mạng."],
  ["fw", 190, 190, "Firewall", "203.0.113.10", "shield", "Chỉ mở 443 từ ngoài vào. Quản trị đi qua VPN."],
  ["lb", 360, 190, "Load balancer", "10.20.10.5", "balance", "Chia tải cho hai web server, tự bỏ server hỏng."],
  ["web1", 550, 100, "portal-web-01", "10.20.20.21", "server", "Web server của Cổng khách hàng. Owner: Trần Thu Hà."],
  ["web2", 550, 280, "portal-web-02", "10.20.20.22", "server", "Bản song song của portal-web-01."],
  ["db", 750, 190, "portal-db-01", "10.20.30.11", "server", "PostgreSQL. Chỉ hai web server được kết nối."],
];
const LINES: [path: string, label: string, x: number, y: number][] = [
  ["M160 216H190", "", 0, 0],
  ["M330 216H360", "443", 345, 204],
  ["M500 216H525V126H550", "8080", 527, 116],
  ["M500 216H525V306H550", "8080", 527, 324],
  ["M690 126H725V216H750", "5432", 728, 116],
  ["M690 306H725V216", "5432", 728, 324],
];

function MapSection() {
  const [ref, seen] = useSeen<HTMLElement>();
  const [chosen, setChosen] = useState("lb");
  const block = BLOCKS.find(([id]) => id === chosen);
  return (
    <section ref={ref} className="landing-panel">
      <div className="landing-intro">
        <h2>Mỗi dự án có một sơ đồ, nối với dữ liệu thật</h2>
        <p>Kéo server từ danh sách vào sơ đồ, nối đường và ghi port. Khi IP hay trạng thái đổi, sơ đồ đổi theo. Mỗi lần lưu là một phiên bản, xem lại được.</p>
      </div>
      <div className="overflow-x-auto">
        <svg className={`landing-map ${seen ? "is-seen" : ""}`} viewBox="0 0 910 390" role="group" aria-label="Sơ đồ mẫu của dự án Cổng khách hàng">
          <g className="landing-zones">
            <rect x="345" y="20" width="170" height="350" rx="4" />
            <text x="357" y="42">
              DMZ 10.20.10.0/24
            </text>
            <rect x="535" y="20" width="170" height="350" rx="4" />
            <text x="547" y="42">
              LAN 10.20.20.0/24
            </text>
            <rect x="735" y="20" width="170" height="350" rx="4" />
            <text x="747" y="42">
              DB 10.20.30.0/24
            </text>
          </g>
          {LINES.map(([path, label, x, y], index) => (
            <g key={path} style={{ "--i": index } as React.CSSProperties}>
              <path className="landing-line" d={path} pathLength={1} />
              {label && (
                <text className="landing-port" x={x} y={y}>
                  {label}
                </text>
              )}
            </g>
          ))}
          {seen &&
            !still() &&
            ["M160 216H525V126H725V216H750", "M160 216H525V306H725V216H750"].map((path, index) => (
              <circle key={path} r="3.5" className="landing-packet">
                <animateMotion dur="4.4s" begin={`${1.8 + index * 2.2}s`} repeatCount="indefinite" path={path} />
              </circle>
            ))}
          {BLOCKS.map(([id, x, y, name, detail, icon], index) => (
            <g key={id} style={{ "--i": index } as React.CSSProperties} className={`landing-block ${chosen === id ? "is-active" : ""}`}>
              <foreignObject x={x} y={y} width="140" height="52">
                <button type="button" aria-pressed={chosen === id} onClick={() => setChosen(id)} onMouseEnter={() => setChosen(id)}>
                  <Icon name={icon} size={16} />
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
      <p key={chosen} className="landing-in landing-note" aria-live="polite">
        <b>{block?.[3]}</b> {block?.[6]}
      </p>
    </section>
  );
}

const SAFETY: [IconName, string, string][] = [
  ["shield", "Xác thực hai lớp", "Bắt buộc với quản trị và nhân viên IT. Có mã khôi phục khi mất điện thoại."],
  ["folder", "Xem đúng phần của mình", "Thành viên dự án chỉ thấy server và sơ đồ của dự án được giao."],
  ["lock", "Mật khẩu server được mã hóa", "Chỉ người được cấp quyền mới mở xem, phải nhập lại mã, và mỗi lần xem đều được ghi lại."],
  ["list", "Nhật ký đầy đủ", "Ai sửa gì, lúc nào, giá trị trước và sau. Không ai xóa được từ ứng dụng."],
  ["report", "Sao lưu hằng ngày", "Toàn bộ dữ liệu và file, đã mã hóa. Khôi phục bằng một lệnh."],
  ["home", "Dữ liệu ở trong công ty", "Chạy trên máy chủ của bạn, không gọi dịch vụ nào bên ngoài."],
];

function Security() {
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <section ref={ref} className={`landing-panel landing-reveal ${seen ? "is-seen" : ""}`}>
      <div className="landing-intro">
        <h2>Thông tin hạ tầng cần được giữ kỹ</h2>
      </div>
      <div className="landing-grid">
        {SAFETY.map(([icon, title, text], index) => (
          <div key={title} style={{ "--i": index } as React.CSSProperties}>
            <Icon name={icon} size={20} />
            <div>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Install({ enter }: { enter: ReactNode }) {
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <section ref={ref} className={`landing-panel landing-install landing-reveal ${seen ? "is-seen" : ""}`}>
      <div>
        <h2>Tự cài trên máy chủ của bạn</h2>
        <p>
          Cần Docker và một tên miền nội bộ. Tải{" "}
          <a className="landing-link" href={SOURCE} rel="noreferrer">
            mã nguồn
          </a>{" "}
          về rồi chạy ba lệnh này.
        </p>
        <div className="pt-5">{enter}</div>
      </div>
      <pre className="mono" tabIndex={0}>
        {["cd infraplot/deploy", "./setup.sh infraplot.example.internal", "docker compose up -d --build"].map((line, index) => (
          <span key={line} style={{ "--i": index } as React.CSSProperties}>
            <i aria-hidden="true">$ </i>
            {line}
            {"\n"}
          </span>
        ))}
      </pre>
    </section>
  );
}

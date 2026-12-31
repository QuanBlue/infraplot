import { behindProxy, expiryIcon, healthIcon, health, type Health, useReason } from "../lib/monitor";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ApiError, api } from "../api/client";
import type { Certificate, CheckType, DomainFile, DomainRow, Scheme, SignIn, WebCheck } from "../api/types";
import { Icon } from "../components/Icon";
import { type ChartPoint, millis, ResponseChart } from "../components/ResponseChart";
import { toast } from "../components/toast";
import { useKept } from "../components/undoDelete";
import { Button, Status } from "../components/ui";
import { date, dateTime } from "../lib/format";
import { useT } from "../lib/i18n";
import { daysUntil } from "../lib/worklist";

export type Beat = { checked_at: string; reason: number; ok: boolean; latency: number; status?: number | null };
export type Monitor = {
  enabled: boolean; paused: boolean; threshold: number; interval_seconds: number;
  port: number | null; allow_untrusted: boolean; healthy: boolean | null;
  check_type: CheckType; web: WebCheck | null; login_set: boolean; stopped: boolean;
  /** Only for people who may use the account. The password is never sent back. */
  username?: string | null;
  /** Behind a proxy: the typed address, where the certificate is read, what was read, and how the last try went. */
  origin?: string | null; origin_place?: string | null; origin_cert?: Certificate | null; origin_reason?: number | null;
  live: Certificate | null; uptime: [number | null, number | null]; average: number | null;
  beats: Beat[]; chart: ChartPoint[];
  events?: { id: string; occurred_at: string; event: number; reason: number | null; status?: number | null; since: string | null }[];
};
type Tried = { ok: boolean; reason: number; status: number | null; latency: number; certificate: { issuer: string; not_after: string } | null;
  origin?: { reason: number; certificate: { issuer: string; not_after: string } | null } | null };

const OFF: Monitor = {
  enabled: false, paused: false, port: null, threshold: 3, interval_seconds: 300, allow_untrusted: false, healthy: null,
  check_type: "tls", web: null, login_set: false, stopped: false, live: null, uptime: [null, null], average: null, beats: [], chart: [],
};
const WEB: WebCheck = {
  scheme: "https", path: null, method: "GET", status_min: 200, status_max: 399, keyword: "", timeout: 10, login: null,
};
const SIGN_IN: SignIn = {
  mode: "form", allow_plain: false, page: "", submit: "", format: "urlencoded", user_field: "username", password_field: "password",
  present: "", absent: "", then_path: "", then_keyword: "",
};

/** What "Watch" in the add dialog turns on. */
export const startMonitor = (id: string, type: "tls" | "http", scheme: Scheme) => api("PUT", `/domains/${id}/monitor`, {
  enabled: true, paused: false, check_type: type,
  ...(type === "http" ? { web: { ...WEB, scheme } } : {}),
});

export function intervalLabel(seconds: number, t: (vi: string, en: string) => string) {
  const [count, vi, en] = seconds % 86400 === 0 ? [seconds / 86400, "ngày", "day"]
    : seconds % 3600 === 0 ? [seconds / 3600, "giờ", "hour"]
      : [Math.round(seconds / 60), "phút", "min"];
  return t(`${count} ${vi}`, `${count} ${en}${en !== "min" && count > 1 ? "s" : ""}`);
}

export function coversHost(cert: Pick<Certificate, "sans" | "cn">, host: string) {
  const name = host.toLowerCase().replace(/\.$/, "");
  return (cert.sans.length ? cert.sans : [cert.cn ?? ""]).some((san) => {
    const pattern = san.toLowerCase().replace(/\.$/, "");
    return pattern === name || (pattern.startsWith("*.") && name.includes(".") &&
      name.slice(name.indexOf(".")) === pattern.slice(1));
  });
}

const HEALTH_ORDER: Health[] = ["down", "pending", "up", "paused"];
/** Sorts what needs attention first, then by uptime. Records nobody watches have no value and go last. */
export function healthRank(item: DomainRow) {
  const state = health({ ...item, enabled: item.monitoring });
  return state === "off" ? null : HEALTH_ORDER.indexOf(state) * 10 + (item.uptime ?? 1);
}
function useHealthLabel() {
  const t = useT();
  return (state: Health) => ({
    up: t("Hoạt động", "Up"), down: t("Đang lỗi", "Down"), pending: t("Đang chờ", "Pending"),
    paused: t("Tạm dừng", "Paused"), off: t("Đang tắt", "Off"),
  })[state];
}
/** Rounded down, so that 100% always means no failure at all. */
export const percent = (share: number) => `${(Math.floor(share * 10_000) / 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`;

export function HealthCell({ item }: { item: DomainRow }) {
  const label = useHealthLabel();
  const t = useT();
  const state = health({ ...item, enabled: item.monitoring });
  const stopped = state === "down" && item.failure_reason === 15;
  if (state === "off") return <span className="text-muted">—</span>;
  const uptime = item.uptime == null ? "" : `24h ${percent(item.uptime)}`;
  return (
    <span className="flex items-center gap-2" title={uptime ? `${t("Khả dụng 24 giờ", "Uptime, last 24 hours")}: ${uptime}` : undefined}>
      <Status icon={healthIcon(state, stopped)} tone={state === "up" ? "ok" : state === "down" ? "error" : "off"}>{stopped ? t("Đã dừng", "Stopped") : label(state)}</Status>
      {uptime && <small className="text-muted max-[1560px]:sr-only">{uptime}</small>}
    </span>
  );
}

function HealthPill({ state, stopped }: { state: Health; stopped: boolean }) {
  const label = useHealthLabel();
  const t = useT();
  return <Status icon={healthIcon(state, stopped)} tone={state === "up" ? "ok" : state === "down" ? "error" : "off"}>
    <b>{state === "down" && stopped ? t("Đã dừng", "Stopped") : label(state)}</b>
  </Status>;
}

export function Heartbeats({ beats }: { beats: Beat[] }) {
  const t = useT();
  const [selected, setSelected] = useState<string | null>(null);
  const reason = useReason();
  const label = (b: Beat) => [dateTime(b.checked_at), millis(b.latency), reason(b.reason, b.status, b.ok)].join(" · ");
  if (!beats.length) return <small className="text-muted">{t("Chưa có lần kiểm tra nào", "No checks yet")}</small>;
  const current = beats.find(b => b.checked_at === selected) ?? beats[0]!;
  return <>
    <div className="flex h-7 items-end gap-0.5" onPointerLeave={() => setSelected(null)}>
      {beats.slice().reverse().map(b => <button key={b.checked_at} type="button" aria-label={label(b)} title={label(b)}
        className="flex h-full min-w-0 max-w-2 flex-1 items-end" onClick={() => setSelected(b.checked_at)}
        onPointerEnter={() => setSelected(b.checked_at)} onFocus={() => setSelected(b.checked_at)} onBlur={() => setSelected(null)}>
        <span className={`w-full rounded-full ${b.ok ? "h-full bg-ok" : "h-3.5 bg-error"}`} />
      </button>)}
    </div>
    <small className="text-[12px]">{current === beats[0] && t("Lần cuối · ", "Last check · ")}{label(current)}</small>
  </>;
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0 rounded-lg bg-subtle px-2.5 py-2">
    <dt className="text-[11.5px] leading-4 text-muted">{label}</dt>
    <dd className="m-0 text-[15px] font-semibold leading-5">{children}</dd>
  </div>;
}

export function MonitorPanel({ item, editable, canFiles }: { item: DomainRow; editable: boolean; canFiles: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const reason = useReason();
  const [settings, setSettings] = useState(false);
  const path = `/domains/${item.id}`;
  const query = useQuery({
    queryKey: ["tls", item.id],
    queryFn: () => api<Monitor>("GET", path + "/monitor"),
    enabled: item.monitoring != null,
    refetchInterval: item.monitoring && !item.paused ? 10000 : false,
  });
  const files = useKept(useQuery({ queryKey: ["domain-files", item.id], queryFn: () => api<DomainFile[]>("GET", path + "/files"), enabled: canFiles }));
  const m = item.monitoring == null && !query.data ? OFF : query.data;
  if (!m) return query.isError ? <small>{t("Không tải được phần giám sát", "Could not load monitoring")}</small> : null;
  // The server decides which certificate counts. Here it only gets its details.
  const source = item.cert_source;
  const file = canFiles && files.data?.flatMap(f => f.certificate ?? [])
    .sort((a, b) => Date.parse(b.not_after) - Date.parse(a.not_after))[0];
  const proxied = behindProxy(item);
  const cert = source === "file" ? file : source?.startsWith("origin") ? m.origin_cert : source ? m.live : null;
  const expiry = item.cert_until ?? (item.kind === "ssl" ? item.expires_on : null);
  const days = daysUntil(expiry ?? "");
  const sourceLabel = source === "origin" ? t("Server gốc", "Origin server")
    : source === "origin_stale" ? t("Server gốc, lần đọc cuối", "Origin server, last reading") : source === "live" ? t("Trực tiếp", "Live") : source === "file" ? t("Tệp", "File")
    : source === "stale" ? t("Lần đọc cuối", "Last reading") : canFiles ? t("Thủ công", "Manual") : t("Bản ghi", "Record");
  const reload = () => Promise.all([query.refetch(), client.invalidateQueries({ queryKey: ["domains"] })]);
  const send = async (method: string, to: string, body?: unknown, done?: string) => {
    try {
      await api(method, path + to, body);
      if (done) toast(done);
      await reload();
    } catch (e) { toast(e instanceof Error ? e.message : t("Không lưu được giám sát", "Could not save monitoring")); }
  };
  const save = (changes: object) => send("PUT", "/monitor", changes);
  const state = health(m);
  const none = <span className="text-muted">—</span>;
  const kind = { tls: "TLS", http: t("Trang web", "Website"), login: t("Đăng nhập", "Sign-in") }[m.check_type];
  const last = m.beats[0];
  return <section className="flex min-w-0 flex-col gap-3 text-[13px] [overflow-wrap:anywhere]">
    <div className="cluster justify-between">
      <div className="flex items-center gap-2"><h3>{t("Giám sát", "Monitoring")}</h3>{m.enabled && <span className="tag">{kind}</span>}</div>
      <HealthPill state={state} stopped={m.stopped} />
    </div>
    {m.stopped && <div role="alert" className="flex flex-col gap-2 rounded-lg border border-error/40 bg-error/8 p-2.5">
      <p><b>{t("Đã dừng đăng nhập thử", "Sign-in check stopped")}</b><br />{t("Trang web từ chối tài khoản 3 lần liên tiếp. InfraPlot dừng lại để tránh làm khóa tài khoản.", "The website rejected the account 3 times in a row. InfraPlot stopped to avoid getting the account locked.")}</p>
      {editable && canFiles && <div className="cluster">
        <Button small variant="primary" onClick={() => setSettings(true)}>{t("Nhập mật khẩu mới", "Enter new password")}</Button>
        <Button small onClick={() => send("POST", "/monitor/resume", undefined, t("Sẽ thử lại một lần", "It will try once more"))}>{t("Thử lại một lần", "Try once more")}</Button>
      </div>}
    </div>}
    {m.check_type === "login" && !m.login_set && <p role="status" className="rounded-lg border border-warn/40 bg-warn/8 p-2.5">
      {t("Chưa có tài khoản để kiểm tra. InfraPlot gỡ tài khoản khi tên miền, địa chỉ hoặc dự án thay đổi, để mật khẩu không bị gửi sang nơi khác.", "There is no account to check with. InfraPlot removes it when the domain, address or project changes, so the password is never sent somewhere else.")}
    </p>}
    {m.enabled && <>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Heartbeats beats={m.beats} />
        {!m.stopped && !m.paused && <small className="text-[12px] text-muted">{t(`Kiểm tra mỗi ${intervalLabel(m.interval_seconds, t)}`, `Checks every ${intervalLabel(m.interval_seconds, t)}`)}</small>}
      </div>
      <dl className="m-0 grid grid-cols-2 gap-1.5">
        <Stat label={t("Phản hồi hiện tại", "Current response")}>{last?.ok ? millis(last.latency) : none}</Stat>
        <Stat label={t("Trung bình 24 giờ", "24-hour average")}>{m.average == null ? none : millis(m.average)}</Stat>
        <Stat label={t("Khả dụng 24 giờ", "Uptime 24 hours")}>{m.uptime[0] == null ? none : percent(m.uptime[0])}</Stat>
        <Stat label={t("Khả dụng 30 ngày", "Uptime 30 days")}>{m.uptime[1] == null ? none : percent(m.uptime[1])}</Stat>
      </dl>
      <ResponseChart points={m.chart} interval={m.interval_seconds} />
    </>}
    {expiry && days !== null && <div className="flex flex-col gap-0.5">
      <div>TLS · {sourceLabel} · {date(expiry)} · <Status icon={expiryIcon(days)} tone={days <= 14 ? "error" : days <= 30 ? "warn" : "ok"}>{days < 0 ? t(`hết hạn ${-days} ngày`, `expired ${-days} days ago`) : t(`còn ${days} ngày`, `${days} days left`)}</Status></div>
      {cert && <small className="text-muted">{t("Cấp bởi", "Issuer")} · {cert.issuer}</small>}
      {source === "live" && m.live && file && m.live.fingerprint !== file.fingerprint && <small>{t("Chứng chỉ trực tiếp khác tệp đã lưu. CDN như Cloudflare có thể dùng chứng chỉ riêng.", "The live certificate differs from the saved file. A CDN such as Cloudflare may use its own edge certificate.")}</small>}
    </div>}
    {proxied && item.protocol !== "http" && <div className="flex flex-col gap-0.5">
      {!expiry && <b className="font-medium">{t("Chưa biết hạn cert gốc", "Origin certificate expiry unknown")}</b>}
      {!m.enabled ? !expiry && <small className="text-muted">{t("Bật giám sát để đọc cert trên server gốc, hoặc tải tệp cert lên.", "Turn on monitoring to read the origin server's certificate, or upload the certificate file.")}</small>
        : !m.origin_place ? <small className="text-muted">{t("Bản ghi không trỏ tới một IP. Hãy nhập Địa chỉ gốc trong Cấu hình, hoặc tải tệp cert lên.", "The record does not point to an IP address. Enter the origin address in Settings, or upload the certificate file.")}</small>
          : m.origin_reason == null ? <small className="text-muted">{t(`Đang chờ đọc cert từ ${m.origin_place}`, `Waiting to read the certificate from ${m.origin_place}`)}</small>
            : m.origin_reason > 2 ? <small className="text-warn">{t(`Không đọc được cert từ ${m.origin_place}`, `Could not read the certificate from ${m.origin_place}`)}: {reason(m.origin_reason)}. {t("Hãy kiểm tra Địa chỉ gốc và firewall, hoặc tải tệp cert lên.", "Check the origin address and firewall, or upload the certificate file.")}</small>
              : <small className="text-muted">{t("Đọc từ", "Read from")} · {m.origin_place}</small>}
      {m.live && <small className="text-muted">{t("Cert của proxy, không tính hạn", "Proxy certificate, not counted")} · {date(m.live.not_after)} · {m.live.issuer}</small>}
    </div>}
    {editable && <div className="cluster">
      {m.enabled ? <>
        {!m.paused && !m.stopped && <Button small onClick={() => send("POST", "/check", undefined, t("Đã xếp lịch kiểm tra", "Check queued"))}>{t("Kiểm tra ngay", "Check now")}</Button>}
        <Button small onClick={() => save({ paused: !m.paused })}>{m.paused ? t("Tiếp tục", "Resume") : t("Tạm dừng", "Pause")}</Button>
        <Button small onClick={() => save({ enabled: false, paused: false })}>{t("Tắt", "Turn off")}</Button>
      </> : <Button small variant="primary" onClick={() => {
        if (m.check_type === "login" && !m.login_set) setSettings(true);
        else save({ enabled: true, paused: false, ...(m === OFF && item.protocol === "http" && { check_type: "http" }) });
      }}>{t("Bật giám sát", "Turn on")}</Button>}
      <Button small aria-expanded={settings} active={settings} onClick={() => setSettings(!settings)}>
        <Icon name="sliders" size={13} />{t("Cấu hình", "Settings")}
      </Button>
    </div>}
    {editable && settings && <MonitorForm item={item} m={m} canFiles={canFiles} path={path} onSaved={async () => { await reload(); setSettings(false); }} />}
    {!!m.events?.length && <details><summary className="cursor-pointer">{t("Lịch sử sự cố", "Incident history")}</summary>
      <ul className="mt-1 grid gap-1 text-xs">
        {m.events.map(e => <li key={e.id}>{dateTime(e.occurred_at)} · {e.event === 1
          ? `${t("Đang lỗi", "Down")}${e.reason ? `: ${reason(e.reason, e.status)}` : ""}`
          : e.event === 2 ? `${t("Hoạt động lại", "Recovered")}${e.since ? ` (${t("gián đoạn từ", "down since")} ${dateTime(e.since)})` : ""}`
            : t("Chứng chỉ đã thay đổi", "Certificate changed")}</li>)}
      </ul>
    </details>}
  </section>;
}

function Labelled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="grid min-w-0 content-start gap-1">
    <span className="font-medium">{label}</span>
    {children}
    {hint && <small className="text-[12px] text-muted">{hint}</small>}
  </label>;
}
function Group({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className="m-0 grid min-w-0 gap-2.5 border-0 border-t border-solid border-border p-0 pt-2.5">
    <legend className="float-left mb-0.5 w-full p-0 text-[12px] font-semibold text-muted">{title}</legend>
    {children}
  </fieldset>;
}

function MonitorForm({ item, m, canFiles, path, onSaved }: {
  item: DomainRow; m: Monitor; canFiles: boolean; path: string; onSaved: () => Promise<void>;
}) {
  const t = useT();
  const reason = useReason();
  const [type, setType] = useState<CheckType>(m.check_type);
  const [web, setWeb] = useState<WebCheck>(m.web ?? { ...WEB, scheme: item.protocol ?? "https" });
  const [login, setLogin] = useState<SignIn>(m.web?.login ?? SIGN_IN);
  const [interval, setInterval] = useState(m.interval_seconds);
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [tried, setTried] = useState<Tried | null>(null);
  // Someone without access to the account may only change when it runs.
  const locked = m.login_set && !canFiles;
  const signIn = type === "login";
  const every = signIn ? Math.max(300, interval) : interval;
  const put = (changes: Partial<WebCheck>) => setWeb({ ...web, ...changes });
  const edit = (changes: Partial<SignIn>) => setLogin({ ...login, ...changes });
  const input = (name: string, value: string, change: (value: string) => void, more: React.InputHTMLAttributes<HTMLInputElement> = {}) =>
    <input className="input mono min-w-0" name={name} value={value} onChange={e => change(e.target.value)} autoComplete="off" spellCheck={false}
      aria-invalid={error instanceof ApiError && error.field === name ? true : undefined} {...more} />;

  const body = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const timing = {
      interval_seconds: every, threshold: Number(data.get("threshold")),
      ...(data.has("origin") && { origin: String(data.get("origin")) }),
    };
    if (locked) return timing;
    // Values of fields that are not shown must not count.
    const byForm = signIn && login.mode === "form";
    const method = byForm ? "GET" : web.method;
    const keyword = byForm || method === "HEAD" ? "" : web.keyword;
    return {
      ...timing, check_type: type, port: Number(data.get("port")) || null, allow_untrusted: data.has("allow_untrusted"),
      ...(type === "tls" ? {} : { web: { ...web, method, keyword, login: signIn ? login : null } }),
      ...(signIn ? { username: String(data.get("username") ?? ""), password: String(data.get("password") ?? "") } : {}),
    };
  };
  const run = async (form: HTMLFormElement, action: "test" | "save") => {
    if (!form.reportValidity()) return;
    setBusy(action);
    setError(null);
    setTried(null);
    try {
      if (action === "test") setTried(await api<Tried>("POST", path + "/monitor/test", body(form)));
      else {
        await api("PUT", path + "/monitor", { ...body(form), ...(m.enabled ? {} : { enabled: true, paused: false }) });
        toast(t("Đã lưu giám sát", "Monitoring saved"));
        await onSaved();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error(t("Có lỗi xảy ra", "Something went wrong")));
      if (failure instanceof ApiError && failure.field) (form.elements.namedItem(failure.field) as HTMLElement | null)?.focus?.();
    } finally {
      setBusy("");
    }
  };
  const types: [CheckType, string, string][] = [
    ["tls", "TLS", t("Chỉ bắt tay TLS và đọc chứng chỉ, không tải trang.", "Only shakes hands and reads the certificate. No page is loaded.")],
    ["http", t("Trang web", "Website"), t("Gửi một yêu cầu HTTP và xem trang có trả lời đúng không.", "Sends one HTTP request and checks the answer.")],
    ["login", t("Đăng nhập", "Sign-in"), t("Đăng nhập bằng tài khoản kiểm tra và xem có thành công không.", "Signs in with a test account and checks that it works.")],
  ];

  return <form className="grid min-w-0 gap-3 rounded-lg border border-border p-3" onSubmit={e => { e.preventDefault(); void run(e.currentTarget, "save"); }}>
    {locked ? <p className="text-muted">{t("Bạn không có quyền xem tài khoản đăng nhập nên chỉ đổi được chu kỳ và số lần lỗi.", "You may not see the sign-in account, so you can only change the interval and the failure count.")}</p> : <>
      <div role="radiogroup" aria-label={t("Kiểu kiểm tra", "Check type")} className="grid grid-cols-3 gap-1 rounded-lg bg-subtle p-1">
        {types.map(([value, label]) => <label key={value}
          className="relative flex min-h-8 cursor-pointer items-center justify-center rounded-md border border-transparent px-1 text-center font-medium text-muted hover:text-text has-[:checked]:border-border has-[:checked]:bg-surface has-[:checked]:text-text has-[:checked]:shadow-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
          <input type="radio" name="check_type" value={value} checked={type === value} disabled={value === "login" && !canFiles} onChange={() => { setType(value); setTried(null); }} className="sr-only" />
          {label}
        </label>)}
      </div>
      <small className="text-[12px] text-muted">{types.find(([value]) => value === type)![2]}{!canFiles && ` ${t("Kiểm tra đăng nhập cần quyền xem thông tin đăng nhập của dự án.", "Sign-in checks need access to the project's credentials.")}`}</small>
      {type === "tls" && item.protocol === "http" && <small className="text-[12px] text-muted">
        {t("Hãy chọn Trang web để kiểm tra HTTP. TLS cần máy chủ hỗ trợ HTTPS trên cổng đã chọn.", "Choose Website to check HTTP. TLS requires an HTTPS-capable server on the selected port.")}
      </small>}
    </>}

    {!locked && type !== "tls" && <>
      <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-2.5">
        <Labelled label={t("Giao thức", "Protocol")}><select className="input" name="scheme" value={web.scheme} onChange={e => put({ scheme: e.target.value as WebCheck["scheme"] })}>
          <option value="https">HTTPS</option><option value="http">HTTP</option>
        </select></Labelled>
        {(!signIn || login.mode === "basic")
          ? <Labelled label={t("Đường dẫn", "Path")}>{input("path", web.path ?? "", path => put({ path: path || null }), { placeholder: item.path || "/" })}</Labelled>
          : <Labelled label={t("Cách đăng nhập", "Method")}><Mode login={login} edit={edit} /></Labelled>}
      </div>
      {signIn && login.mode === "basic" && <Labelled label={t("Cách đăng nhập", "Method")}><Mode login={login} edit={edit} /></Labelled>}
    </>}

    {!locked && signIn && <>
      {web.scheme === "http" && <label className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/8 p-2.5">
        <input type="checkbox" className="checkbox mt-0.5" name="allow_plain" checked={login.allow_plain} onChange={e => edit({ allow_plain: e.target.checked })} />
        <span>{t("Vẫn gửi mật khẩu qua HTTP. Ai trên đường truyền cũng đọc được mật khẩu này.", "Send the password over HTTP anyway. Anyone on the network path can read it.")}</span>
      </label>}
      <Group title={t("Tài khoản kiểm tra", "Test account")}>
        <div className="grid grid-cols-2 gap-2.5">
          <Labelled label={t("Tên đăng nhập", "Username")}><input className="input min-w-0" name="username" defaultValue={m.username ?? ""} autoComplete="off" maxLength={200} spellCheck={false} /></Labelled>
          <Labelled label={t("Mật khẩu", "Password")}><input className="input min-w-0" type="password" name="password" autoComplete="new-password" maxLength={500} placeholder={m.login_set ? t("Giữ nguyên", "Unchanged") : ""} /></Labelled>
        </div>
        <small className="text-[12px] text-muted">{t("Nên tạo một tài khoản riêng, ít quyền nhất có thể. Mật khẩu được mã hóa và không hiện lại.", "Use a separate account with as few permissions as possible. The password is encrypted and never shown again.")}</small>
      </Group>
      {login.mode === "form" && <>
        <Group title={t("Biểu mẫu đăng nhập", "Sign-in form")}>
          <Labelled label={t("Đường dẫn nhận đăng nhập", "Sign-in address")} hint={t("Địa chỉ mà biểu mẫu gửi tới.", "Where the form is sent.")}>{input("submit", login.submit, submit => edit({ submit }), { placeholder: "/login", required: true })}</Labelled>
          <Labelled label={t("Trang mở trước", "Page opened first")} hint={t("Để lấy cookie và mã CSRF ẩn trong biểu mẫu. Bỏ trống nếu không cần.", "For its cookies and the CSRF code hidden in the form. Leave empty if not needed.")}>{input("page", login.page, page => edit({ page }), { placeholder: "/login" })}</Labelled>
          <Labelled label={t("Kiểu gửi", "Sent as")}><select className="input" name="format" value={login.format} onChange={e => edit({ format: e.target.value as SignIn["format"] })}>
            <option value="urlencoded">{t("Biểu mẫu thường", "Normal form")}</option><option value="json">JSON (API)</option>
          </select></Labelled>
          <div className="grid grid-cols-2 gap-2.5">
            <Labelled label={t("Trường tên", "Username field")}>{input("user_field", login.user_field, user_field => edit({ user_field }), { required: true })}</Labelled>
            <Labelled label={t("Trường mật khẩu", "Password field")}>{input("password_field", login.password_field, password_field => edit({ password_field }), { required: true })}</Labelled>
          </div>
        </Group>
        <Group title={t("Dấu hiệu thành công (cần ít nhất một)", "Signs of success (at least one)")}>
          <small className="text-[12px] text-muted">{t("Nhiều trang vẫn trả về mã 200 khi sai mật khẩu, nên cần một nội dung để phân biệt.", "Many sites answer 200 to a wrong password, so some text has to tell the two apart.")}</small>
          <Labelled label={t("Phải có nội dung", "Text that must appear")}>{input("present", login.present, present => edit({ present }), { placeholder: t("Đăng xuất", "Sign out") })}</Labelled>
          <Labelled label={t("Không được có nội dung", "Text that must not appear")}>{input("absent", login.absent, absent => edit({ absent }), { placeholder: t("Sai mật khẩu", "Wrong password") })}</Labelled>
          <div className="grid grid-cols-2 gap-2.5">
            <Labelled label={t("Mở tiếp trang", "Then open")}>{input("then_path", login.then_path, then_path => edit({ then_path }), { placeholder: "/account" })}</Labelled>
            <Labelled label={t("Trang đó phải có", "It must contain")}>{input("then_keyword", login.then_keyword, then_keyword => edit({ then_keyword }))}</Labelled>
          </div>
        </Group>
      </>}
      <p className="text-[12px] text-muted">{t("Không dùng được với trang có captcha, mã OTP/2FA, đăng nhập một lần (SSO) hoặc trang chỉ đăng nhập bằng script. Với loại cuối, hãy chọn JSON và gọi thẳng API đăng nhập.", "Does not work with a captcha, OTP/2FA codes, single sign-on (SSO), or pages that sign in through scripts only. For the last kind choose JSON and call the sign-in API directly.")}</p>
    </>}

    <Group title={t("Điều kiện và lịch", "Conditions and schedule")}>
      {!locked && type !== "tls" && <>
        <div className="grid grid-cols-2 gap-2.5">
          {(!signIn || login.mode === "basic") && <Labelled label={t("Phương thức", "Request")}><select className="input" name="method" value={web.method} onChange={e => put({ method: e.target.value as WebCheck["method"] })}>
            <option>GET</option><option>HEAD</option>
          </select></Labelled>}
          <Labelled label={t("Thời gian chờ (giây)", "Timeout (seconds)")}>{input("timeout", String(web.timeout), value => put({ timeout: Number(value) }), { type: "number", min: 1, max: 30, required: true })}</Labelled>
          <Labelled label={t("Mã HTTP từ", "Status from")}>{input("status_min", String(web.status_min), value => put({ status_min: Number(value) }), { type: "number", min: 100, max: 599, required: true })}</Labelled>
          <Labelled label={t("đến", "to")}>{input("status_max", String(web.status_max), value => put({ status_max: Number(value) }), { type: "number", min: 100, max: 599, required: true })}</Labelled>
        </div>
        {(!signIn || login.mode === "basic") && web.method === "GET" && <Labelled label={t("Từ khóa phải có (không bắt buộc)", "Keyword (optional)")} hint={t("Tìm trong 512 KB đầu của trang.", "Searched in the first 512 KB of the page.")}>{input("keyword", web.keyword, keyword => put({ keyword }))}</Labelled>}
      </>}
      <div className="grid grid-cols-2 gap-2.5">
        <Labelled label={t("Chu kỳ", "Interval")}><select className="input" name="interval" value={every} onChange={e => setInterval(Number(e.target.value))}>
          {Array.from(new Set([60, 300, 900, 3600, 21600, 86400, every])).filter(n => !signIn || n >= 300).sort((a, b) => a - b).map(n => <option key={n} value={n}>{intervalLabel(n, t)}</option>)}
        </select></Labelled>
        <Labelled label={t("Số lần lỗi để báo", "Failures before alert")}><input className="input" type="number" name="threshold" min={1} max={10} required defaultValue={m.threshold} /></Labelled>
        {!locked && <Labelled label={t("Cổng", "Port")}><input className="input" type="number" name="port" min={1} max={65535} placeholder={String(item.port || (type !== "tls" && web.scheme === "http" ? 80 : 443))} defaultValue={m.port ?? ""} /></Labelled>}
      </div>
      {!locked && (type === "tls" || web.scheme === "https") && <label className="flex items-center gap-2"><input type="checkbox" className="checkbox" name="allow_untrusted" defaultChecked={m.allow_untrusted} /> {t("Chấp nhận CA không tin cậy", "Accept untrusted issuer")}</label>}
    </Group>

    {behindProxy(item) && <Group title={t("Cert trên server gốc", "Origin server certificate")}>
      <Labelled label={t("Địa chỉ gốc", "Origin address")} hint={t("IP hoặc tên máy phía sau proxy mà InfraPlot tới được, có thể kèm cổng. Bỏ trống thì dùng IP ở ô Trỏ tới. Chỉ dùng để đọc cert, mỗi giờ một lần.", "IP or host name behind the proxy that InfraPlot can reach, with an optional port. Leave empty to use the record's target IP. Only used to read the certificate, once an hour.")}>
        <input className="input mono min-w-0" name="origin" defaultValue={m.origin ?? ""} maxLength={260} autoComplete="off" spellCheck={false}
          placeholder={(!m.origin && m.origin_place) || "10.20.0.5:443"} aria-invalid={error instanceof ApiError && error.field === "origin" ? true : undefined} />
      </Labelled>
    </Group>}

    {error && <p role="alert" className="text-error">{error.message}</p>}
    {tried && <div role="status" className={`rounded-lg border p-2.5 ${tried.ok ? "border-ok/40 bg-ok/8" : "border-error/40 bg-error/8"}`}>
      <Status icon={healthIcon(tried.ok ? "up" : "down")} tone={tried.ok ? "ok" : "error"}><b>{tried.ok ? t("Đạt", "Passed") : t("Không đạt", "Failed")}</b></Status>
      <div>{reason(tried.reason, tried.status, tried.ok)} · {millis(tried.latency)}</div>
      {tried.certificate && <small className="text-muted">{t("Chứng chỉ đến", "Certificate until")} {date(tried.certificate.not_after)} · {tried.certificate.issuer}</small>}
      {tried.origin && <div>{t("Cert gốc", "Origin certificate")} · {tried.origin.certificate
        ? `${date(tried.origin.certificate.not_after)} · ${tried.origin.certificate.issuer}` : reason(tried.origin.reason)}</div>}
    </div>}
    <div className="cluster">
      <Button small variant="primary" type="submit" disabled={!!busy}>{busy === "save" ? t("Đang lưu…", "Saving…") : m.enabled ? t("Lưu cấu hình", "Save settings") : t("Lưu và bật", "Save and turn on")}</Button>
      {!locked && <Button small disabled={!!busy} onClick={e => void run(e.currentTarget.form!, "test")}>{busy === "test" ? t("Đang thử…", "Testing…") : t("Thử ngay", "Test now")}</Button>}
    </div>
    {!locked && signIn && <small className="text-[12px] text-muted">{t("Mỗi lần thử là một lần đăng nhập thật.", "Every test is a real sign-in.")}</small>}
  </form>;
}

function Mode({ login, edit }: { login: SignIn; edit: (changes: Partial<SignIn>) => void }) {
  const t = useT();
  return <select className="input" name="mode" value={login.mode} onChange={e => edit({ mode: e.target.value as SignIn["mode"] })}>
    <option value="form">{t("Biểu mẫu hoặc API", "Form or API")}</option><option value="basic">HTTP Basic</option>
  </select>;
}

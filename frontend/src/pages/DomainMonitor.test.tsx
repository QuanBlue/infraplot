import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Certificate, DomainRow, Me, WebCheck } from "../api/types";
import { ResponseChart } from "../components/ResponseChart";
import { Toaster } from "../components/toast";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { healthRank, type Monitor, MonitorPanel, percent } from "./DomainMonitor";
import { DomainDialog } from "./Domains";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.unstubAllGlobals();
});

const web: WebCheck = {
  scheme: "https", path: null, method: "GET", status_min: 200, status_max: 399, keyword: "", timeout: 10,
  login: {
    mode: "form", allow_plain: false, page: "/login", submit: "/session", format: "urlencoded", user_field: "user", password_field: "pass",
    present: "Sign out", absent: "", then_path: "", then_keyword: "",
  },
};
const base: Monitor = {
  enabled: true, paused: false, threshold: 3, interval_seconds: 300, port: null, allow_untrusted: false, healthy: true,
  check_type: "login", web, login_set: true, stopped: false, username: "robot", live: null, uptime: [0.995, 1], average: 120.4,
  beats: [{ checked_at: "2026-01-01T00:00:00Z", ok: true, latency: 98, reason: 0 }], chart: [], events: [],
};

type Call = { method: string; url: string; body: Record<string, unknown> };
async function show(node: React.ReactNode, monitor?: Partial<Monitor>, reply: (call: Call) => Response = () => Response.json({})) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const modal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: url.replace("/api/v1/domains", ""), body: init?.body ? JSON.parse(String(init.body)) : null };
    if (call.method === "GET") return Response.json(call.url.endsWith("/monitor") ? { ...base, ...monitor } : []);
    calls.push(call);
    return reply(call);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  for (const key of ["servers", "projects"]) client.setQueryData([key], []);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "superadmin" }, permissions: ["servers.edit"], owner_projects: [], bo_projects: [] } as unknown as Me;
  cleanups.push(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    HTMLDialogElement.prototype.showModal = modal;
  });
  await act(async () => root.render(<QueryClientProvider client={client}><MeContext value={me}>{node}<Toaster /></MeContext></QueryClientProvider>));
  await act(async () => { await new Promise((done) => setTimeout(done)); });
  const click = async (name: string) => {
    const target = Array.from(box.querySelectorAll<HTMLElement>("button,label")).find((b) => b.textContent!.trim() === name);
    expect(target, name).toBeDefined();
    await act(async () => target!.click());
  };
  const type = (name: string, value: string) => act(async () => {
    const field = box.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  const has = (name: string) => !!box.querySelector(`[name="${name}"]`);
  return { box, calls, click, type, has };
}
const row = (more: Partial<DomainRow> = {}) => ({ id: "d1", kind: "domain", name: "site.test", project_id: null, protocol: "https", port: null, path: "", monitoring: true, ...more }) as DomainRow;
const panel = (monitor: Partial<Monitor> = {}, canFiles = true, reply?: (call: Call) => Response) =>
  show(<MonitorPanel item={row()} editable canFiles={canFiles} />, monitor, reply);

test("the panel shows the numbers of the monitor", async () => {
  const { box } = await panel();
  const stats = Object.fromEntries(Array.from(box.querySelectorAll("dl > div"), (d) => [d.children[0]!.textContent, d.children[1]!.textContent]));
  expect(stats).toEqual({ "Current response": "98 ms", "24-hour average": "120 ms", "Uptime 24 hours": "99,5%", "Uptime 30 days": "100%" });
  expect(box.textContent).toContain("Checks every 5 min");
  expect(percent(0.99999)).toBe("99,99%");
});

test("only the fields that apply are shown", async () => {
  const { click, has, type } = await panel({ check_type: "tls", web: null, login_set: false, interval_seconds: 60 });
  await click("Settings");
  expect(["port", "allow_untrusted", "interval"].every(has)).toBe(true);
  expect(["path", "keyword", "username", "timeout"].some(has)).toBe(false);
  await click("Website");
  expect(["path", "keyword", "method", "status_min", "timeout"].every(has)).toBe(true);
  expect(has("password")).toBe(false);
  await type("method", "HEAD");
  expect(has("keyword")).toBe(false);
  await type("method", "GET");
  await click("Sign-in");
  expect(["username", "password", "submit", "page", "present", "absent", "then_path"].every(has)).toBe(true);
  expect(["path", "keyword", "allow_plain"].some(has)).toBe(false);
  // No sign-in more often than every five minutes.
  const options = Array.from(document.querySelectorAll<HTMLOptionElement>('[name="interval"] option'), (o) => o.value);
  expect(options[0]).toBe("300");
  await type("scheme", "http");
  expect(has("allow_plain")).toBe(true);
  await type("mode", "basic");
  expect(["path", "keyword", "username"].every(has)).toBe(true);
  expect(["submit", "present"].some(has)).toBe(false);
});

test("a test shows its result, and a refused save explains itself and keeps the form", async () => {
  const { box, calls, click, type } = await panel({}, true, (call) => call.url.endsWith("/test")
    ? Response.json({ ok: false, reason: 10, status: 503, latency: 42, certificate: null })
    : Response.json({ code: "invalid", message: "Needs a sign of success", field: "present" }, { status: 422 }));
  await click("Settings");
  expect(box.querySelector<HTMLInputElement>('[name="password"]')!.value).toBe("");
  await type("password", "hunter2");
  await click("Test now");
  expect(calls[0]).toMatchObject({ method: "POST", url: "/d1/monitor/test", body: { check_type: "login", username: "robot", password: "hunter2" } });
  expect(box.querySelector('form [role="status"]')!.textContent).toContain("Unexpected status (HTTP 503) · 42 ms");
  await click("Save settings");
  expect(calls[1]).toMatchObject({ method: "PUT", url: "/d1/monitor", body: { web: { login: { submit: "/session" } } } });
  expect(box.querySelector('form [role="alert"]')!.textContent).toBe("Needs a sign of success");
  expect(box.querySelector('[name="present"]')!.getAttribute("aria-invalid")).toBe("true");
});

test("values of hidden fields are not sent", async () => {
  const { calls, click, type } = await panel({ check_type: "http", web: { ...web, login: null }, login_set: false }, true, () => Response.json({ ok: true, reason: 0, status: 200, latency: 1, certificate: null }));
  await click("Settings");
  await type("keyword", "Welcome");
  await type("method", "HEAD");
  await click("Test now");
  await click("Sign-in");
  await click("Test now");
  expect(calls.map((c) => c.body.web)).toMatchObject([{ method: "HEAD", keyword: "", login: null }]);
});

test("without access to the account only the schedule can change", async () => {
  const { box, calls, click, has } = await panel({ web: { ...web, login: null }, username: undefined }, false);
  await click("Settings");
  expect(["username", "password", "port", "check_type", "allow_untrusted"].some(has)).toBe(false);
  await click("Save settings");
  expect(calls[0]!.body).toEqual({ interval_seconds: 300, threshold: 3 });
  expect(box.querySelector("form")).toBeNull();
});

test("a stopped sign-in asks for a new password or a manual try", async () => {
  const { box, calls, click, has } = await panel({ stopped: true, healthy: false });
  expect(box.querySelector('[role="alert"]')!.textContent).toContain("rejected the account 3 times");
  expect(box.textContent).not.toContain("Checks every");
  expect(Array.from(box.querySelectorAll("button"), (b) => b.textContent)).not.toContain("Check now");
  await click("Try once more");
  expect(calls[0]).toMatchObject({ method: "POST", url: "/d1/monitor/resume" });
  await click("Enter new password");
  expect(has("password")).toBe(true);
});

test("the chart breaks at failures and pauses, and says the same in words", async () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const { box } = await show(<ResponseChart now={now} interval={300} points={[
    { at: at(100), latency: 100, failed: 0 }, { at: at(90), latency: 1900, failed: 0 },
    { at: at(80), latency: null, failed: 2 },
    { at: at(70), latency: 90, failed: 0 }, { at: at(60), latency: 80, failed: 1 },
    { at: at(10), latency: 70, failed: 0 },
  ]} />);
  expect(box.querySelectorAll("path[fill=none]")).toHaveLength(2);
  expect(box.querySelectorAll("circle")).toHaveLength(1);
  expect(box.querySelectorAll("[data-failed]")).toHaveLength(2);
  const svg = box.querySelector("svg")!;
  const words = document.getElementById(svg.getAttribute("aria-describedby")!)!.textContent;
  expect(words).toContain("Slowest 1.900 ms");
  expect(words).toContain("3 failed checks");
  await act(async () => svg.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  expect(box.querySelector('[aria-live="polite"]')!.textContent).toContain("70 ms");
});

test("records that need attention sort first", () => {
  const rows = [row({ healthy: true, uptime: 1 }), row({ healthy: false, uptime: 0.2 }), row({ healthy: true, uptime: 0.5 }), row({ paused: true }), row({ monitoring: false }), row({ healthy: null })];
  const ranked = rows.map(healthRank);
  expect(ranked[4]).toBeNull();
  expect([1, 5, 2, 0, 3].map((n) => ranked[n]!)).toEqual(ranked.filter((n) => n !== null).sort((a, b) => a - b));
});

test("website settings start with the domain protocol and retain a saved scheme", async () => {
  const item = row({ protocol: "http", port: 8080 });
  const fresh = await show(<MonitorPanel item={item} editable canFiles />, { check_type: "tls", web: null, login_set: false });
  await fresh.click("Settings");
  await fresh.click("Website");
  expect(fresh.box.querySelector<HTMLSelectElement>('[name="scheme"]')?.value).toBe("http");

  const saved = await show(<MonitorPanel item={item} editable canFiles />, { check_type: "http", web: { ...web, login: null }, login_set: false });
  await saved.click("Settings");
  expect(saved.box.querySelector<HTMLSelectElement>('[name="scheme"]')?.value).toBe("https");
});

test("the add dialog can turn monitoring on after saving", async () => {
  const close = vi.fn();
  const { box, calls, click, type } = await show(<DomainDialog record={null} onClose={close} />, undefined,
    (call) => Response.json(call.url === "" ? { id: "new" } : {}));
  await type("name", "shop.test");
  await type("protocol", "http");
  await type("port", "8080");
  await click("Website");
  await act(async () => { box.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(calls.map((c) => c.method + c.url)).toEqual(["POST", "PUT/new/monitor"]);
  expect(calls[0]!.body).toMatchObject({ protocol: "http", port: 8080 });
  expect(calls[1]!.body).toMatchObject({ enabled: true, check_type: "http", web: { scheme: "http", login: null } });
  expect(close).toHaveBeenCalledOnce();
});

test("a proxied domain follows the certificate of its origin server", async () => {
  const cert = (issuer: string, until: string) => ({ issuer, not_after: `${until}T00:00:00Z`, fingerprint: issuer, sans: [], cn: null }) as unknown as Certificate;
  const live = cert("Edge CA", "2040-01-01");
  const proxied = (item: Partial<DomainRow>, monitor: Partial<Monitor>) =>
    show(<MonitorPanel item={row({ proxied: true, ...item })} editable canFiles />, { check_type: "tls", web: null, login_set: false, live, ...monitor });
  const known = await proxied({ cert_source: "origin", cert_until: "2041-02-03" },
    { origin_place: "10.0.0.5:443", origin_reason: 0, origin_cert: cert("Origin CA", "2041-02-03") });
  expect(known.box.textContent).toContain("TLS · Origin server · 03/02/2041");
  expect(known.box.textContent).toContain("Issuer · Origin CA");
  expect(known.box.textContent).toContain("Proxy certificate, not counted · 01/01/2040 · Edge CA");

  const failed = await proxied({}, { origin_place: "10.0.0.5:443", origin_reason: 5 });
  expect(failed.box.textContent).toContain("Origin certificate expiry unknown");
  expect(failed.box.textContent).toContain("Could not read the certificate from 10.0.0.5:443: Connection failed");
  await failed.click("Settings");
  await failed.type("origin", "10.0.0.6:8443");
  await failed.click("Save settings");
  expect(failed.calls[0]!.body).toMatchObject({ origin: "10.0.0.6:8443" });

  const direct = await show(<MonitorPanel item={row({ cert_source: "live", cert_until: "2040-01-01" })} editable canFiles />, { check_type: "tls", web: null, login_set: false, live });
  expect(direct.box.textContent).not.toContain("Proxy certificate");
  await direct.click("Settings");
  expect(direct.has("origin")).toBe(false);
});

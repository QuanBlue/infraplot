import { expiryIcon, healthIcon } from "../lib/monitor";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import type { Certificate, DomainFile, DomainRow, Me } from "../api/types";
import { Toaster } from "../components/toast";
import { UNDO_MS } from "../components/undoDelete";
import { setLang } from "../lib/i18n";
import type { Issue } from "../api/queries";
import { issueLink } from "../lib/worklist";
import { MeContext } from "../me";
import { coversHost, Heartbeats, intervalLabel, MonitorPanel } from "./DomainMonitor";
import { ExpiryBadge, DomainDialog, Domains } from "./Domains";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.unstubAllGlobals();
});

function render(content: React.ReactNode, role = "superadmin", data: Record<string, unknown> = {}) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["servers"], []);
  client.setQueryData(["projects"], []);
  for (const [key, value] of Object.entries(data)) client.setQueryData([key, "d1"], value);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role }, permissions: ["servers.edit"], owner_projects: [], bo_projects: [] } as unknown as Me;
  cleanups.push(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    HTMLDialogElement.prototype.showModal = show;
  });
  act(() => root.render(<QueryClientProvider client={client}><MeContext.Provider value={me}>
    {content}<Toaster />
  </MeContext.Provider></QueryClientProvider>));
  return box;
}

test("SANs override CN and wildcards match exactly one label", () => {
  const cert = { sans: ["*.example.org"], cn: "example.org" };
  expect(coversHost(cert, "WWW.example.org")).toBe(true);
  expect(coversHost(cert, "example.org")).toBe(false);
  expect(coversHost(cert, "api.a.example.org")).toBe(false);
});

test("heartbeat tooltips are ordered and describe failures", () => {
  const box = render(<Heartbeats beats={[
    { checked_at: "2026-01-01T00:01:00Z", ok: false, latency: 23, reason: 3 },
    { checked_at: "2026-01-01T00:00:00Z", ok: true, latency: 10, reason: 0 },
  ]} />);
  const labels = Array.from(box.querySelectorAll("button[title]"), el => el.getAttribute("title"));
  expect(labels[0]).toContain("10 ms");
  expect(labels[1]).toContain("Hostname mismatch");
});

test("server edit alone cannot attach shared files", () => {
  render(<DomainDialog record={null} onClose={vi.fn()} />, "user");
  expect(document.querySelector('input[type="file"]')).toBeNull();
});

test("save precedes uploads and partial failure keeps record and names failed file", async () => {
  const close = vi.fn();
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("bad.pem")) return Response.json({}, { status: 500 });
    return Response.json(url.endsWith("/domains") ? { id: "saved" } : []);
  });
  vi.stubGlobal("fetch", fetch);
  const box = render(<DomainDialog record={null} onClose={close} />);
  const form = document.querySelector("dialog form")!;
  form.querySelector<HTMLInputElement>('[name="name"]')!.value = "example.org";
  Object.defineProperty(form.querySelector('input[type="file"]')!, "files",
    { value: ["bad.pem", "good.pem"].map(name => new File(["data"], name)) });
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(close).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.map(([url]) => url).filter(url => url.includes("/domains"))).toEqual([
    "/api/v1/domains", "/api/v1/domains/saved/files?name=bad.pem", "/api/v1/domains/saved/files?name=good.pem",
  ]);
  expect(box.textContent).toContain("Upload failed for bad.pem");
});

test("domain URLs fill protocol, port and subpath and preserve fields omitted from the URL", async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
    Response.json(url.endsWith("/domains") ? { id: "saved" } : []));
  vi.stubGlobal("fetch", fetch);
  const box = render(<DomainDialog record={null} onClose={vi.fn()} />);
  const form = box.querySelector("dialog form")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const paste = (url: string) => act(() => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => url } });
    field("name").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  expect(field("protocol").value).toBe("https");
  expect(field("port").placeholder).toBe("443");
  paste("https://shop.example.com:8443/dmsdata");
  expect(field("name").value).toBe("shop.example.com");
  expect(field("port").value).toBe("8443");
  expect(field("path").value).toBe("/dmsdata");
  paste("http://shop.example.com");
  expect(field("protocol").value).toBe("http");
  expect(field("port").value).toBe("8443");
  expect(field("path").value).toBe("/dmsdata");

  await act(async () => {
    field("name").value = "https://app.example.org:9443/status";
    field("name").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  expect(field("name").value).toBe("app.example.org");
  expect(field("protocol").value).toBe("https");
  expect(field("port").value).toBe("9443");
  expect(field("path").value).toBe("/status");
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const saved = fetch.mock.calls.find(([url]) => url.endsWith("/domains"))![1]!;
  expect(JSON.parse(String(saved.body))).toMatchObject({
    protocol: "https", name: "app.example.org", port: 9443, path: "/status",
  });
});

test("protocol changes follow the default ports and keep custom ports", () => {
  const box = render(<DomainDialog record={null} onClose={vi.fn()} />);
  const protocol = box.querySelector<HTMLSelectElement>('[name="protocol"]')!;
  const port = box.querySelector<HTMLInputElement>('[name="port"]')!;
  const change = (value: string) => act(() => {
    protocol.value = value;
    protocol.dispatchEvent(new Event("change", { bubbles: true }));
  });
  change("http");
  expect(port.value).toBe("80");
  expect(box.textContent).toContain("Choose Website to check HTTP.");
  change("https");
  expect(port.value).toBe("443");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(port, "3000");
    port.dispatchEvent(new Event("input", { bubbles: true }));
  });
  change("http");
  expect(port.value).toBe("3000");
  for (const kind of ["ssl", "license"]) {
    act(() => box.querySelector<HTMLInputElement>(`[name="kind"][value="${kind}"]`)!.click());
    expect(box.querySelector('[name="protocol"]')).toBeNull();
  }
});

test.each([
  ["en", "Enter a valid domain name"],
  ["vi", "Nhập tên miền hợp lệ"],
] as const)("invalid domain errors follow the selected language (%s)", async (lang, message) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    code: "invalid_domain", field: "name", message: "Invalid domain from the API",
  }, { status: 422 })));
  const box = render(<DomainDialog record={null} onClose={vi.fn()} />);
  act(() => setLang(lang));
  const form = box.querySelector("dialog form")!;
  const name = form.querySelector<HTMLInputElement>('[name="name"]')!;
  name.value = "invalid";
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(box.querySelector('[role="alert"]')?.textContent).toContain(message);
});

const isoDay = (days: number) => {
  const at = new Date();
  at.setDate(at.getDate() + days);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(n => String(n).padStart(2, "0")).join("-");
};

test("table certificate dates use the app format and say when they are close or past", () => {
  const text = (days: number) => render(<ExpiryBadge expiresOn={isoDay(days)} />).childNodes[0]!.textContent;
  const shown = (days: number) => isoDay(days).split("-").reverse().join("/");
  expect(text(200)).toBe(shown(200));
  expect(text(12)).toBe("12d left");
  expect(text(-3)).toBe("Expired 3d ago");
  expect(render(<ExpiryBadge expiresOn={isoDay(-3)} />).querySelector(".is-error")).not.toBeNull();
  expect(render(<ExpiryBadge expiresOn={isoDay(25)} />).querySelector(".status--warn")).not.toBeNull();
});

test("intervals are shown with their unit", () => {
  const en = (_: string, text: string) => text;
  const vi = (text: string) => text;
  expect([60, 900, 3600, 21600, 86400].map(n => intervalLabel(n, en))).toEqual(["1 min", "15 min", "1 hour", "6 hours", "1 day"]);
  expect([60, 3600, 86400].map(n => intervalLabel(n, vi))).toEqual(["1 phút", "1 giờ", "1 ngày"]);
});

const cert = (issuer: string, until: string): Certificate => ({
  subject: "", cn: "example.org", sans: ["example.org"], issuer, serial: "1", fingerprint: issuer,
  not_before: "2020-01-01T00:00:00Z", not_after: `${until}T00:00:00Z`,
});

function panel(item: Partial<DomainRow>, role?: string) {
  const monitor = {
    enabled: item.monitoring, paused: false, threshold: 3, interval_seconds: 86400, port: null, allow_untrusted: false,
    check_type: "tls", web: null, login_set: false, stopped: false, average: null, chart: [], healthy: true, live: cert("Live CA", "2041-01-01"), uptime: [1, 1], beats: [],
    events: [{ id: "e", occurred_at: "2026-01-01T00:09:00Z", event: 1, reason: 5, since: "2026-01-01T00:00:00Z" }],
  };
  const file = (id: string, certificate: Certificate) => ({ id, name: id, certificate }) as DomainFile;
  // Listed newest upload first: the old certificate was uploaded last.
  const files = [file("old", cert("Old file CA", "2030-01-01")), file("new", cert("New file CA", "2042-01-01"))];
  const row = { id: "d1", kind: "ssl", name: "example.org", project_id: null, expires_on: "2029-01-01", ...item } as DomainRow;
  return render(<MonitorPanel item={row} editable canFiles={role === undefined} />, role, { tls: monitor, "domain-files": files });
}

test("the panel follows the certificate chosen by the server", () => {
  const stopped = panel({ monitoring: false, cert_source: "file", cert_until: "2042-01-01" });
  expect(stopped.textContent).toContain("TLS · File · 01/01/2042");
  expect(stopped.textContent).toContain("New file CA");
  expect(stopped.textContent).not.toContain("Live CA");
  expect(stopped.textContent).not.toContain("differs");

  const live = panel({ monitoring: true, cert_source: "live", cert_until: "2041-01-01" });
  expect(live.textContent).toContain("TLS · Live · 01/01/2041");
  expect(live.textContent).toContain("Live CA");
  expect(live.textContent).toContain("differs");
  expect(live.textContent).toContain("Down: Connection failed");
  expect(live.textContent).toContain("Checks every 1 day");

  const hidden = panel({ monitoring: false, cert_source: null, cert_until: null }, "user");
  expect(hidden.textContent).toContain("TLS · Record · 01/01/2029");
  expect(hidden.textContent).not.toContain("file CA");
});

const row = (id: string, more: Partial<DomainRow> = {}) => ({
  id, kind: "domain", name: `${id}.example.org`, project_id: "p", project: "PAY", project_name: "Pay", server_id: null, server: null,
  record_type: "A", proxied: false, zero_trust: false, protocol: "https", port: null, path: "", target: "10.0.0.1", provider: "VNPT", expires_on: null,
  auto_renew: false, cost: null, currency: "VND", note: "", file_count: 0, version: 1, ...more,
}) as DomainRow;
const many = Array.from({ length: 30 }, (_, n) => row(`n${String(n).padStart(2, "0")}`));
const other = [row("cert", { kind: "ssl" }), row("cert2", { kind: "ssl", project_id: "q", project: "SHOP" }), row("office", { kind: "license" })];

/** The whole page. `served` is what the server answers, `cached` what was loaded before the visit. */
function page(cached: DomainRow[] = [...many, ...other], served = cached) {
  setLang("en");
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const files = [{ id: "file1", name: "site.pem", kind: "cert", size: 10, created_at: "2026-01-01T00:00:00Z" }];
  const monitor = { enabled: false, check_type: "tls", uptime: [null, null], beats: [], chart: [], events: [] };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => init?.method === "DELETE" ? new Response(null, { status: 204 })
    : Response.json(url === "/api/v1/domains" ? served : url === "/api/v1/domains/kept/files" ? files : url.endsWith("/monitor") ? monitor : []));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["domains"], cached);
  const box = document.body.appendChild(document.createElement("div"));
  const me = { user: { id: "me", role: "superadmin" }, permissions: ["servers.edit", "projects.edit"], owner_projects: [], bo_projects: [] } as unknown as Me;
  let root = createRoot(box);
  let router!: ReturnType<typeof createMemoryRouter>;
  const open = async (entries: string[], projectId?: string) => {
    await act(async () => root.unmount());
    root = createRoot(box);
    router = createMemoryRouter([{ path: "*", element: <Domains projectId={projectId} /> }], { initialEntries: entries });
    await act(async () => root.render(<QueryClientProvider client={client}><MeContext value={me}><RouterProvider router={router} /><Toaster /></MeContext></QueryClientProvider>));
  };
  cleanups.push(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    localStorage.clear();
    HTMLDialogElement.prototype.showModal = showModal;
  });
  const click = async (name: string) => {
    const button = Array.from(box.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === name || b.textContent === name);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  return {
    box, click, fetch, open,
    back: () => act(async () => { await router.navigate(-1); }),
    path: () => router.state.location.pathname,
    query: () => Object.fromEntries(new URLSearchParams(router.state.location.search)),
    type: (selector: string, text: string) => act(async () => {
      const field = box.querySelector<HTMLInputElement>(selector)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }),
    column: (name: string) => act(async () => {
      Array.from(box.querySelectorAll("dialog label")).find((l) => l.textContent?.trim() === name)!.querySelector("input")!.click();
    }),
    tab: () => box.querySelector('nav [aria-current="page"] span')!.textContent,
    names: () => Array.from(box.querySelectorAll("tbody th"), (th) => th.textContent!.split(".")[0]),
    head: () => Array.from(box.querySelectorAll("thead th"), (th) => th.textContent),
    widths: () => [...new Set(Array.from(box.querySelectorAll("tr"), (tr) => tr.cells.length))],
    panel: () => box.querySelector("aside h2")?.textContent,
    message: () => Array.from(box.querySelectorAll('[role="status"]'), (el) => el.textContent).find((text) => text!.includes("doesn't exist")),
  };
}

test("the detail panel links and copies the full address using its saved protocol", async () => {
  const { box, click, open } = page([row("app", { protocol: "http", port: 8080, path: "/status" })]);
  const address = "http://app.example.org:8080/status";
  const writeText = vi.fn(async (_value: string) => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  cleanups.push(() => {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });
  await open(["/domains?open=app"]);
  expect(box.querySelector("tbody th")?.getAttribute("title")).toBe(address);
  expect(box.querySelector(`aside a.link[href="${address}"]`)?.textContent).toBe(address);
  await click("Copy");
  expect(writeText).toHaveBeenCalledWith(address);
  await click("Edit app.example.org");
  expect(box.querySelector<HTMLSelectElement>('[name="protocol"]')?.value).toBe("http");
});

test("a website opens from its row or the panel in a new tab, and wildcards offer no link", async () => {
  const { box, open, query } = page([row("d1", { name: "shop.example.com", protocol: "http", port: 8080, path: "/app" }), row("d2", { name: "*.example.com" })]);
  await open(["/domains"]);
  const links = () => [...box.querySelectorAll<HTMLAnchorElement>('a[title="Open website"]')];
  expect(links().map((link) => [link.getAttribute("href"), link.target, link.rel])).toEqual([
    ["http://shop.example.com:8080/app", "_blank", "noopener noreferrer"],
  ]);
  links()[0]!.addEventListener("click", (event) => event.preventDefault());
  await act(async () => links()[0]!.click());
  // Opening the site does not also open the record.
  expect(query()).toEqual({});
  await act(async () => links()[0]!.closest("tr")!.click());
  expect(box.querySelector('aside a[title="Open website"]')!.getAttribute("href")).toBe("http://shop.example.com:8080/app");
});

test("search, tab, sort, page and size survive a reload, and Back returns to the previous tab", async () => {
  const { back, box, click, names, open, path, query, tab, type } = page();
  await open(["/start", "/domains"]);
  await type('input[type="search"]', "n");
  await act(async () => box.querySelector<HTMLElement>("thead th button")!.click());
  await act(async () => box.querySelector<HTMLElement>("thead th button")!.click());
  await click("Next page");
  expect(query()).toEqual({ "domains.q": "n", "domains.sort": "name.desc", "domains.page": "2" });
  await open(["/start", "/domains?" + new URLSearchParams(query())]);
  expect(names()).toEqual(["n04", "n03", "n02", "n01", "n00"]);
  await act(async () => Array.from(box.querySelectorAll<HTMLElement>("nav button")).find((b) => b.textContent!.startsWith("SSL"))!.click());
  expect(query()).toEqual({ "domains.q": "n", "domains.sort": "name.desc", "domains.tab": "ssl" });
  expect(tab()).toBe("SSL Certs");
  await back();
  expect(tab()).toBe("Domains");
  expect(query()["domains.page"]).toBe("2");
  await back();
  expect(path()).toBe("/start");
});

test.each(["domains.tab=bad", "domains.sort=bad.asc", "domains.sort=name.up", "domains.page=0", "domains.page=x", "domains.size=7"])(
  "invalid ?%s falls back to the default", async (search) => {
    const { names, open, tab } = page();
    await open(["/domains?" + search]);
    expect(tab()).toBe("Domains");
    expect(names()).toEqual(many.slice(0, 25).map((d) => d.id));
  },
);

test("inside a project the page keeps its own parameters, columns and saved filters", async () => {
  const { box, click, column, head, names, open, panel, query, tab, type, widths } = page();
  await open(["/projects/p?tab=domains&open=n01&q=outer"], "p");
  expect(panel()).toBeUndefined();
  expect(names()).toHaveLength(25);
  expect(head()).not.toContain("Project");
  expect(box.querySelector('tbody th [aria-label="HTTPS"]')).not.toBeNull();
  await act(async () => box.querySelector<HTMLElement>("tbody tr")!.click());
  expect(query()).toEqual({ tab: "domains", open: "n01", q: "outer", "domains.open": "n00" });
  await type('input[type="search"]', "n0");
  expect(query()).toMatchObject({ tab: "domains", q: "outer", "domains.q": "n0" });
  await click("Table options");
  await column("Proxy");
  await type('[aria-label="Filter name"]', "Mine");
  await click("Save filters");
  expect(widths()).toEqual([5]);
  // The full page starts clean, and a record of another project does not open in this one.
  await open(["/domains"]);
  expect(widths()).toEqual([7]);
  await click("Table options");
  expect(box.querySelector('[aria-label="Delete Mine"]')).toBeNull();
  await open(["/projects/p?tab=domains&domains.open=cert2"], "p");
  expect(panel()).toBeUndefined();
  expect(tab()).toBe("Domains");
});

test("hidden columns leave no gaps, stay hidden per tab, and the name always shows", async () => {
  const { box, click, column, head, open, widths } = page();
  await open(["/domains"]);
  expect(head()).toEqual(["Domain", "SSL expiry", "Status", "Project", "Target / Value", "Proxy", "Zero Trust"]);
  await click("Table options");
  const choices = Array.from(box.querySelectorAll("dialog label"), (l) => l.textContent?.trim());
  expect(choices).not.toContain("Domain");
  expect(choices).not.toContain("Provider");
  await column("Record");
  await column("Note");
  expect(head()).toContain("Record");
  expect(head()).toContain("Note");
  await click("Reset to default");
  await column("Proxy");
  expect(head()).toEqual(["Domain", "SSL expiry", "Status", "Project", "Target / Value", "Zero Trust"]);
  expect(widths()).toEqual([6]);
  const table = box.querySelector("table")!;
  expect(table.classList).toContain("fewer-columns");
  expect(table.style.getPropertyValue("--shown-columns")).toBe("5");
  expect(table.querySelector("thead th")!.classList).toContain("col-flex");
  await click("Compact");
  expect(table.classList).toContain("dense-rows");
  await open(["/domains?domains.tab=ssl"]);
  expect(head()).toEqual(["Name", "SSL expiry", "Status", "Project", "Target / Server", "Provider", "Note"]);
  await click("Table options");
  for (const name of ["Project", "Target / Server", "SSL expiry", "Status", "Provider", "Note"]) await column(name);
  expect(head()).toEqual(["Name"]);
});

test("old table options pick up new hidden columns and retain density, filters and later column choices", async () => {
  const { box, click, column, head, open, query } = page();
  localStorage.setItem("infraplot-table-v1-domains-me", JSON.stringify({
    compact: true, hidden: ["target"], views: [{ name: "Earlier", filters: { q: "n1" } }],
  }));
  await open(["/domains"]);
  expect(head()).toEqual(["Domain", "SSL expiry", "Status", "Project", "Proxy", "Zero Trust"]);
  expect(box.querySelector("table")?.classList.contains("dense-rows")).toBe(true);
  expect(JSON.parse(localStorage.getItem("infraplot-table-v1-domains-me")!)).toMatchObject({
    hidden: ["target", "record_type", "domain_note"], defaultHiddenApplied: true,
  });
  await click("Table options");
  await column("Record");
  await column("Note");
  await open(["/domains"]);
  expect(head()).toContain("Record");
  expect(head()).toContain("Note");
  expect(head()).not.toContain("Target / Value");
  expect(box.querySelector("table")?.classList.contains("dense-rows")).toBe(true);
  await click("Table options");
  await click("Earlier");
  expect(query()["domains.q"]).toBe("n1");
});

test("protocol, proxy and Zero Trust are identifiable in the table and details", async () => {
  const { box, open } = page([
    row("secured", { provider: "Cloudflare", proxied: true, zero_trust: true, monitoring: true, healthy: true, uptime: 1 }),
    row("plain", { protocol: "http" }),
    row("cert", { kind: "ssl" }),
  ]);
  await open(["/domains?open=secured"]);
  const [secured, plain] = box.querySelectorAll("tbody tr");
  expect(secured!.querySelector('[aria-label="HTTPS"] svg')?.classList.contains("lucide-lock")).toBe(true);
  expect(plain!.querySelector('[aria-label="HTTP, not encrypted"]')?.getAttribute("title")).toBe("HTTP, not encrypted");
  expect(plain!.querySelector('[aria-label="HTTP, not encrypted"]')?.classList.contains("text-warn")).toBe(true);
  for (const section of [secured!, box.querySelector("aside")!]) {
    const proxied = section.querySelector('[aria-label="Proxied (Cloudflare / CDN)"]');
    expect(proxied?.querySelector("svg")?.classList.contains("fill-current")).toBe(true);
    const trusted = section.querySelector('[aria-label="Cloudflare Zero Trust is on"]');
    expect(trusted?.querySelector("svg")?.classList.contains("lucide-shield")).toBe(true);
    expect(trusted?.classList.contains("bg-indigo-700")).toBe(true);
  }
  const dns = plain!.querySelector('[aria-label="DNS only (direct)"]');
  expect(dns?.querySelector("svg")?.classList.contains("lucide-cloud")).toBe(true);
  expect(dns?.querySelector("svg")?.classList.contains("fill-current")).toBe(false);
  expect(plain!.querySelector("td:last-child")?.textContent).toBe("—");
  const uptime = secured!.querySelector('[title="Uptime, last 24 hours: 24h 100%"]');
  expect(uptime?.querySelector("small")?.textContent).toBe("24h 100%");
  expect(uptime?.classList.contains("items-center")).toBe(true);
  expect(box.querySelector('aside h2 [aria-label="HTTPS"]')).not.toBeNull();
  await act(async () => setLang("vi"));
  expect(plain!.querySelector('[aria-label="HTTP, không mã hóa"]')).not.toBeNull();
  await open(["/domains?open=cert"]);
  expect(box.querySelector("tbody th [role=img]")).toBeNull();
  expect(box.querySelector("aside h2 [role=img]")).toBeNull();
});

test("a saved filter brings back the search and sort and leaves the tab alone", async () => {
  const { click, names, open, query, type } = page();
  await open(["/domains?domains.q=n1&domains.sort=name.desc"]);
  await click("Table options");
  await type('[aria-label="Filter name"]', "Tens");
  await click("Save filters");
  await open(["/domains?domains.q=zzz&domains.page=2&keep=1"]);
  expect(names()).toEqual([]);
  await click("Table options");
  await click("Tens");
  expect(query()).toEqual({ keep: "1", "domains.q": "n1", "domains.sort": "name.desc" });
  expect(names()[0]).toBe("n19");
});

test("a link opens its record on another tab, past the search and past the page", async () => {
  const { back, click, names, open, panel, path, query, tab, type } = page();
  await open(["/start", "/domains?open=cert"]);
  expect(panel()).toBe("cert.example.org");
  expect(tab()).toBe("SSL Certs");
  // Closing stays on the tab that was showing and adds no history entry.
  await click("Close");
  expect(panel()).toBeUndefined();
  expect(tab()).toBe("SSL Certs");
  expect(query()).toEqual({ "domains.tab": "ssl" });
  await back();
  expect(path()).toBe("/start");

  await open(["/domains?open=n29&domains.q=n0"]);
  expect(panel()).toBe("n29.example.org");
  expect(names()).not.toContain("n29");
  await type('input[type="search"]', "n1");
  expect(panel()).toBe("n29.example.org");
  await open(["/domains?open=n29"]);
  expect(panel()).toBe("n29.example.org");
  expect(names()).not.toContain("n29");
});

test("clicking a row puts it in the address without a history entry, and another tab closes it", async () => {
  const { back, box, open, panel, path, query } = page();
  await open(["/start", "/domains"]);
  const rows = () => box.querySelectorAll<HTMLElement>("tbody tr");
  await act(async () => rows()[3]!.click());
  expect(query()).toEqual({ open: "n03" });
  expect(rows()[3]!.className).toBe("is-selected");
  await act(async () => rows()[4]!.click());
  expect(panel()).toBe("n04.example.org");
  await act(async () => Array.from(box.querySelectorAll<HTMLElement>("nav button")).find((b) => b.textContent!.startsWith("Licenses"))!.click());
  expect(query()).toEqual({ "domains.tab": "license" });
  expect(panel()).toBeUndefined();
  await back();
  expect(panel()).toBe("n04.example.org");
  await back();
  expect(path()).toBe("/start");
});

test("a link to a missing or hidden record says so, and can be dismissed", async () => {
  const { box, click, message, names, open, panel, query } = page();
  await open(["/domains?open=gone&domains.q=n0"]);
  expect(message()).toContain("This record doesn't exist, or you don't have access to it.");
  expect(panel()).toBeUndefined();
  expect(names()).toHaveLength(10);
  await click("Close");
  expect(message()).toBeUndefined();
  expect(query()).toEqual({ "domains.q": "n0" });
  expect(box.querySelector("table")).not.toBeNull();
});

test("a record newer than the loaded list opens after asking the server, without the message", async () => {
  const { fetch, message, open, panel } = page(many, [...many, row("fresh", { kind: "ssl" })]);
  await open(["/domains?open=fresh"]);
  expect(panel()).toBe("fresh.example.org");
  expect(message()).toBeUndefined();
  expect(fetch.mock.calls.filter(([url]) => url === "/api/v1/domains")).toHaveLength(1);
});

test("a failed request does not claim that the record is missing", async () => {
  const { fetch, message, open } = page(many);
  fetch.mockImplementation(async () => Response.json({}, { status: 500 }));
  await open(["/domains?open=gone"]);
  expect(message()).toBeUndefined();
});

test("monitored domains show their status and refresh every 30 seconds with a record open", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  cleanups.push(() => vi.useRealTimers());
  const watched = row("watched", { monitoring: true, healthy: true, paused: false, cert_until: "2041-01-02", cert_source: "live", uptime: 0.99996 });
  const { box, fetch, open, panel } = page([watched], [{ ...watched, healthy: false }]);
  await open(["/domains?open=watched"]);
  expect(box.querySelector("tbody td")!.textContent).toBe("02/01/2041");
  expect(box.querySelector("tbody th small")).toBeNull();
  const status = () => box.querySelector("tbody td:nth-child(3) .status")!.parentElement!.textContent;
  // Rounded down: a single failure never reads as 100%.
  expect(status()).toBe("Up24h 99,99%");
  const calls = () => fetch.mock.calls.filter(([url]) => url === "/api/v1/domains").length;
  expect(calls()).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(calls()).toBe(1);
  await act(() => vi.waitFor(() => expect(status()).toContain("Down")));
  expect(panel()).toBe("watched.example.org");
});

test("deleting can be undone, and asks first only when certificate files would go too", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanups.push(() => vi.useRealTimers());
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const { box, click, fetch, names, open, panel, query } = page([row("bare"), row("kept", { file_count: 1 })]);
  const deleted = () => fetch.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => url);
  await open(["/domains?open=bare"]);
  await click("Delete bare.example.org");
  expect(names()).toEqual(["kept"]);
  expect(panel()).toBeUndefined();
  expect(query()).toEqual({});
  await act(async () => box.querySelector<HTMLElement>(".toast__action")!.click());
  expect(names()).toEqual(["bare", "kept"]);
  await wait(UNDO_MS * 2);
  expect(deleted()).toEqual([]);

  await open(["/domains?open=kept"]);
  await wait(0);
  await click("Delete file");
  expect(box.querySelector("aside")!.textContent).not.toContain("site.pem");
  await wait(UNDO_MS * 2);
  expect(deleted()).toEqual(["/api/v1/domain-files/file1"]);

  await click("Delete kept.example.org");
  expect(names()).toContain("kept");
  expect(panel()).toBe("kept.example.org");
  expect(box.querySelector("aside")!.textContent).toContain("and all attached cert files?");
  await act(async () => box.querySelector<HTMLElement>("aside .btn--danger")!.click());
  expect(names()).toEqual(["bare"]);
  await wait(UNDO_MS * 2);
  expect(deleted()).toEqual(["/api/v1/domain-files/file1", "/api/v1/domains/kept"]);
});

test("the work list links a domain without a project to its record", () => {
  const access = { canEditServers: () => true, canManageProject: () => true };
  const link = (issue: string, project_id: string | null) => issueLink({ issue, entity: "domain", id: "d1", project_id } as Issue, access);
  for (const issue of ["domain_expiring", "cert_expiring"]) {
    expect(link(issue, null)).toBe("/domains?open=d1");
    expect(link(issue, "p")).toBe("/projects/p?domain=d1");
  }
});

test("saved expiry sort uses certificate dates and registration dates stay hidden", async () => {
  const { box, names, open } = page([
    row("later", { expires_on: "2020-01-01", cert_until: "2040-01-01" }),
    row("first", { expires_on: "2040-01-01", cert_until: "2039-01-01" }),
  ]);
  await open(["/domains?domains.sort=expires_on.asc"]);
  expect(names()).toEqual(["first", "later"]);
  expect(box.textContent).not.toContain("2020");
  expect(box.querySelectorAll("tbody .status svg[aria-hidden=true]")).toHaveLength(2);
});

test("editing a domain keeps hidden renewal fields unchanged", async () => {
  const fetch = vi.fn(async (_url: string, options: RequestInit) => Response.json(options.method === "PATCH" ? { id: "d1" } : []));
  vi.stubGlobal("fetch", fetch);
  const renewal = { expires_on: "2036-05-01", auto_renew: true, cost: 500, currency: "USD" };
  const box = render(<DomainDialog record={row("d1", renewal)} onClose={vi.fn()} />);
  expect(box.querySelector('[name="expires_on"], #domain-cost')).toBeNull();
  await act(async () => box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const patch = fetch.mock.calls.find(([, options]) => options.method === "PATCH");
  expect(JSON.parse(patch![1].body as string)).toMatchObject(renewal);
});

test("expiry filter ignores registration and uses the licence date on its own tab", async () => {
  const { open, names, head } = page([
    row("expired", { cert_until: isoDay(-1) }), row("registration", { expires_on: isoDay(-1) }),
    row("license", { kind: "license", expires_on: isoDay(-1) }),
  ]);
  await open(["/domains?domains.expiry=expired"]);
  expect(names()).toEqual(["expired"]);
  await open(["/domains?domains.tab=license&domains.expiry=expired"]);
  expect(names()).toEqual(["license"]);
  expect(head()).toContain("Expires");
});

test("health, certificate and license icons distinguish states without color", () => {
  expect([healthIcon("up"), healthIcon("down"), healthIcon("pending"), healthIcon("paused"), healthIcon("down", true)])
    .toEqual(["circleCheck", "circleX", "clock", "circlePause", "lock"]);
  expect([-1, 0, 30, 31].map(days => expiryIcon(days))).toEqual(["shieldX", "shieldAlert", "shieldAlert", "shieldCheck"]);
  expect([-1, 14, 31].map(days => expiryIcon(days, true))).toEqual(["calendarX", "calendarClock", "calendarCheck"]);
});

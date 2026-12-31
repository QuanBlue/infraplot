import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import { attentionIssues, type Issue } from "../api/queries";
import type { DomainRow, Me, ProjectRow, ServerRow } from "../api/types";
import { getLang, setLang } from "../lib/i18n";
import { daysUntil, workGroups, workStages } from "../lib/worklist";
import { MeContext } from "../me";
import { Overview } from "./Overview";

const now = new Date(2026, 11, 30, 23, 30);
const project = (id: string, name: string) => ({ id, name, code: id.toUpperCase(), owner: "Lan", owner_id: "c1", archived: false }) as ProjectRow;
const server = (id: string, project_id: string, more = {}) => ({
  id, name: id, project_id, project_name: project_id, role: "Web", status: "active", environment: "production", owner: "An",
  primary_ip: "10.0.0.1", ips: "10.0.0.1, 10.0.0.2", vip_ip: "10.0.0.3", elastic_ip: "", review_due: "2026-12-20T05:00:00Z", ...more,
}) as ServerRow;
const issue = (kind: string, entity: string, id: string, detail = "", more: Partial<Issue> = {}): Issue =>
  ({ issue: kind, entity, id, name: id, project_id: "p1", project: "P1", owner: "An", detail, ...more });
const editor = { canEditServers: () => true, canManageProject: () => true };
const viewer = { canEditServers: () => false, canManageProject: () => false };
const groups = (issues: Issue[], access = editor) =>
  workGroups(issues, { servers: [server("s1", "p1")], projects: [project("p1", "Shop")], access, lang: "en", now });

test("a plain date counts whole days whatever the time of day", () => {
  expect(daysUntil("2026-12-31", now)).toBe(1);
  expect(daysUntil("2026-12-30", now)).toBe(0);
  expect(daysUntil("10.0.0.1, 10.0.0.2", now)).toBeNull();
  expect(daysUntil("", now)).toBeNull();
});

test("groups run from expired and overdue down to housekeeping, most overdue item first", () => {
  const result = groups([
    issue("no_ports", "server", "s1"),
    issue("warranty_ending", "asset", "a1", "2027-01-10", { project_id: null, project: null }),
    issue("domain_expiring", "domain", "soon", "2027-01-05"),
    issue("mystery", "gadget", "m1"),
    issue("domain_expiring", "domain", "gone", "2026-12-28", { owner: "Registrar" }),
    issue("cert_expiring", "domain", "cert-soon", "2027-01-02"),
    issue("cert_expiring", "domain", "cert-gone", "2026-12-29"),
    issue("vuln_due_soon", "vulnerability", "v3", "2027-01-01"),
    issue("not_reviewed", "server", "s1", "2026-09-20"),
    issue("vuln_overdue", "vulnerability", "v1", "2026-12-29"),
    issue("vuln_overdue", "vulnerability", "v2", "2026-12-01"),
  ]);
  expect(result.map((group) => group.key)).toEqual([
    "domain_expiring:expired", "cert_expiring:expired", "vuln_overdue", "domain_expiring", "cert_expiring",
    "vuln_due_soon", "not_reviewed", "no_ports", "warranty_ending", "mystery",
  ]);
  const by = Object.fromEntries(result.map((group) => [group.key, group]));
  expect(by.vuln_overdue!.items.map((item) => [item.issue.id, item.note])).toEqual([["v2", "29 days late"], ["v1", "1 day late"]]);
  // The person to ask is the project owner, not the registrar.
  expect(by["domain_expiring:expired"]!.items[0]).toMatchObject({ project: "Shop", owner: "Lan", note: "Expired 2 days ago" });
  expect(by["domain_expiring:expired"]).toMatchObject({ label: "Domain / SSL expired", tone: "error" });
  // Measured from when the review was due, not from the last one.
  expect(by.not_reviewed!.items[0]!.note).toBe("10 days late");
  // A kind this page has never heard of still shows.
  expect(by.mystery).toMatchObject({ label: "Mystery", items: [{ to: "/projects/p1" }] });
});

test("each item links to where it is fixed, or to its record for people who cannot edit", () => {
  const all = [
    issue("no_ports", "server", "s1"),
    issue("inactive_contact", "server", "s1", "An"),
    issue("retired_with_ip", "server", "s1", "10.0.0.1"),
    issue("domain_expiring", "domain", "d1", "2027-01-05"),
    issue("vuln_overdue", "vulnerability", "v1", "2026-12-01"),
    issue("warranty_ending", "asset", "a1", "2027-01-10", { project_id: null }),
  ];
  const links = (access = editor) => Object.fromEntries(groups(all, access).map((group) => [group.key, group.items[0]!.to]));
  expect(links()).toEqual({
    no_ports: "/servers/s1/edit?section=network",
    inactive_contact: "/projects/p1?tab=settings",
    retired_with_ip: "/servers/s1",
    domain_expiring: "/projects/p1?domain=d1",
    vuln_overdue: "/vulnerabilities/v1",
    warranty_ending: "/assets/a1",
  });
  expect(links(viewer)).toMatchObject({ no_ports: "/servers/s1", inactive_contact: "/servers/s1" });
});

function mount(data: Record<string, unknown>, responses: Record<string, () => Response | Promise<Response>> = {}) {
  const previousLang = getLang();
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = showModal; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    const respond = responses[url.replace("/api/v1/", "")];
    return respond ? respond() : Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  // Use the app's retry budget so the error tests exercise the query-level override.
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: 2 } } });
  for (const key of ["issues", "projects", "servers", "completeness", "domains"]) {
    if (!responses[key]) client.setQueryData([key], data[key] ?? []);
  }
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "user" }, permissions: ["projects.view"], owner_projects: ["p1"], bo_projects: [] } as unknown as Me;
  act(() => root.render(
    <QueryClientProvider client={client}><MeContext value={me}><MemoryRouter><Overview /></MemoryRouter></MeContext></QueryClientProvider>,
  ));
  onTestFinished(() => { act(() => root.unmount()); client.clear(); box.remove(); vi.unstubAllGlobals(); setLang(previousLang); });
  const button = (text: string) => [...box.querySelectorAll("button")].find((el) => el.textContent?.includes(text))!;
  return { box, button, fetch, click: (el: HTMLElement) => act(() => el.click()) };
}

const projects = [project("p1", "Alpha"), project("p2", "Beta"), project("p3", "Gamma")];

test("work falls into overdue, due soon and needs an update", () => {
  const stages = workStages(groups([
    issue("no_ports", "server", "s1"),
    issue("vuln_pending_retest", "vulnerability", "retest", "2026-12-01"),
    issue("cert_expiring", "domain", "cert", "2027-01-02"),
    issue("domain_expiring", "domain", "later", "2027-01-20"),
    issue("domain_expiring", "domain", "gone", "2026-12-28"),
    issue("not_reviewed", "server", "s1"),
  ]));
  const names = (key: keyof typeof stages) => stages[key].map((row) => `${row.issue.name}: ${row.what}`);
  expect(names("overdue")).toEqual(["gone: Domain / SSL expired", "s1: Review overdue"]);
  // Nearest date first, whatever the kind.
  expect(stages.soon.map((row) => row.issue.id)).toEqual(["cert", "later"]);
  expect(stages.update.map((row) => row.issue.id)).toEqual(["retest", "s1"]);
});

const domain = (id: string, more: Partial<DomainRow> = {}) =>
  ({ id, name: id, project_id: "p1", kind: "domain", monitoring: true, healthy: false, failure_reason: 5, ...more }) as DomainRow;

test("the card opens the chosen stage, shows every row, and closes on navigation", () => {
  const domains = Array.from({ length: 7 }, (_, i) => domain(`web-${i}`));
  const issues = [issue("cert_expiring", "domain", "web-0", "2020-01-01"), issue("no_ports", "server", "s1")];
  const { box, button, click } = mount({ projects, domains, issues });
  expect(button("Down").getAttribute("aria-label")).toBe("Down: 7 items");
  expect(button("Cert expired").getAttribute("aria-label")).toBe("Cert expired: 1 item");
  expect(button("Cert expiring")).toBeUndefined();
  expect(box.querySelector(".proj-stat")!.textContent).toContain("0Cert expiring");
  expect(box.querySelector("dialog")).toBeNull();
  click(button("Cert expired"));
  expect(box.querySelector('dialog [aria-selected="true"]')!.textContent).toBe("Cert expired1");
  expect(box.querySelectorAll(".work-list li")).toHaveLength(1);
  click(box.querySelector<HTMLElement>("dialog [role=tab]")!);
  expect(box.querySelectorAll(".work-list li")).toHaveLength(7);
  const link = box.querySelector<HTMLAnchorElement>(".work-list a")!;
  expect(link.getAttribute("href")).toBe("/projects/p1?domain=web-0");
  expect(link.textContent).toContain("Alpha · Lan");
  click(link);
  expect(box.querySelector("dialog")).toBeNull();
});

test("only certificate dates count, once per visible record and within scope", () => {
  const domains = [domain("ssl", { kind: "ssl" }), domain("site"), domain("license", { kind: "license" }), domain("other", { project_id: "p2" })];
  const issues = domains.flatMap(d => ["cert_expiring", "domain_expiring"].map(kind =>
    issue(kind, "domain", d.id, "2020-01-01", { project_id: d.project_id })));
  expect(attentionIssues(issues, domains, "p1").map(i => i.id)).toEqual(["ssl", "site"]);
});

test("paused, disabled and pending checks, registration dates and server issues leave the card clear", () => {
  const domains = [domain("paused", { paused: true }), domain("off", { monitoring: false }), domain("pending", { healthy: null })];
  const { box } = mount({ projects, domains, issues: [issue("domain_expiring", "domain", "off"), issue("no_ports", "server", "web")] });
  expect(box.querySelector(".proj-stat")!.textContent).toContain("All domains & SSL are fine");
  expect(box.querySelector(".proj-stat button")).toBeNull();
});

const internalError = () => Response.json({
  code: "internal", message: "Hệ thống gặp lỗi. Hãy thử lại sau.", field: null,
}, { status: 500 });

test("slow issues leave the server tree and stats usable while the card loads", async () => {
  let finishIssues!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finishIssues = resolve; });
  const { box, button, click } = mount({ projects, servers: [server("web", "p1")] }, { issues: () => pending });
  const card = box.querySelector(".work-card")!;
  expect(card.textContent).toContain("Loading…");
  expect(card.textContent).not.toContain("All domains & SSL are fine");
  expect(box.textContent).toContain("Servers in use1");
  expect(box.textContent).toContain("Projects3");
  click(button("Expand all"));
  expect(box.querySelector("table")!.textContent).toContain("web");

  await act(async () => { finishIssues(Response.json([])); });
  await vi.waitFor(() => expect(card.textContent).toContain("All domains & SSL are fine"));
  expect(box.querySelector(".work-card")).toBe(card);
});

test.each([
  { source: "issues", notice: "SSL dates unavailable", metric: "Down: 1 item" },
  { source: "domains", notice: "Domain status", metric: "Cert expired: 1 item" },
])("keeps available work and retries only $source", async ({ source, notice, metric }) => {
  let recovered = false;
  const { box, button, fetch } = mount({
    projects, domains: [domain("web")], issues: [
      issue("cert_expiring", "domain", "web", "2020-01-01"),
      issue("domain_expiring", "domain", "ambiguous", "2020-01-01"),
    ],
  }, { [source]: () => recovered ? Response.json([]) : internalError() });
  const card = box.querySelector(".work-card")!;
  await act(async () => { await vi.waitFor(() => expect(card.textContent).toContain(notice)); });
  expect(card.querySelector(`button[aria-label="${metric}"]`)).not.toBeNull();
  expect(card.textContent).not.toContain("All domains & SSL are fine");
  expect(fetch.mock.calls).toEqual([[`/api/v1/${source}`, expect.anything()]]);

  recovered = true;
  await act(async () => { button("Retry").click(); });
  await vi.waitFor(() => expect(button("Retry")).toBeUndefined());
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/api/v1/${source}`, `/api/v1/${source}`]);
});

test("both failures stay in the to-do card, follow the selected language and recover on retry", async () => {
  let recovered = false;
  const respond = () => recovered ? Response.json([]) : internalError();
  const { box, button, fetch } = mount({ projects }, { issues: respond, domains: respond });
  const card = box.querySelector(".proj-stats > .proj-stat")!;
  await act(async () => { await vi.waitFor(() => expect(card.textContent).toContain("Could not load data")); });
  expect(card.textContent).toContain("The system encountered an error");
  expect(card.textContent).toContain("SSL dates and status unavailable");
  expect(card.textContent).not.toContain("Hệ thống gặp lỗi");
  expect(card.textContent).not.toContain("All domains & SSL are fine");
  expect(card.contains(button("Retry"))).toBe(true);
  expect(box.querySelector("table")!.textContent).toContain("Alpha");

  act(() => setLang("vi"));
  expect(card.textContent).toContain("Chưa tải được dữ liệu");
  expect(card.textContent).toContain("Hệ thống gặp lỗi");
  expect(card.textContent).not.toContain("Could not load data");

  recovered = true;
  await act(async () => { button("Thử lại").click(); });
  await vi.waitFor(() => expect(card.textContent).toContain("Tên miền & SSL đều ổn"));
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
    "/api/v1/domains", "/api/v1/domains", "/api/v1/issues", "/api/v1/issues",
  ]);
});

test("the tree says what is missing, sorts by the most missing, and lists every address", () => {
  const completeness = { p1: { score: 90, missing: 2 }, p2: { score: null, missing: 0 }, p3: { score: 40, missing: 9 } };
  const { box, button, click } = mount({ projects, servers: [server("web", "p1")], completeness });
  const order = () => [...box.querySelectorAll(".project-tree-toggle .project-tree-name")].map((el) => el.textContent);
  expect(order()).toEqual(["Alpha", "Beta", "Gamma"]);
  const row = (name: string) => [...box.querySelectorAll(".project-tree-parent")].find((el) => el.textContent!.includes(name))!;
  expect(row("Beta").textContent).toContain("—");
  expect(row("Gamma").querySelector('a[href="/projects/p3?missing=1"]')!.textContent).toBe("9 details missing");
  click(button("Most missing first"));
  expect(order()).toEqual(["Gamma", "Alpha", "Beta"]);
  const disclosure = row("Alpha").querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(row("Alpha").querySelector('[title="1 server"]')).not.toBeNull();
  click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(box.querySelector("tbody td.mono")!.textContent).toBe("10.0.0.110.0.0.2VIP10.0.0.3");
  click(button("Collapse all"));
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(box.querySelector("tbody td.mono")).toBeNull();
});

test("a project previews five servers and links to its page for the rest, but a search shows every match", () => {
  const servers = Array.from({ length: 7 }, (_, i) => server(`web-${i}`, "p1"));
  const { box, button, click } = mount({ projects, servers: [...servers, ...servers.slice(0, 5).map((s) => ({ ...s, id: `b-${s.id}`, project_id: "p2" }))] });
  click(button("Expand all"));
  const body = (name: string) => [...box.querySelectorAll("tbody")].find((el) => el.textContent!.includes(name))!;
  expect(body("Alpha").querySelectorAll(".project-tree-server-row")).toHaveLength(5);
  const more = body("Alpha").querySelector<HTMLAnchorElement>(".project-tree-continuation a")!;
  expect(more.textContent).toBe("View all 7 servers in project →");
  expect(more.getAttribute("href")).toBe("/projects/p1?tab=servers");
  expect(body("Beta").querySelectorAll(".project-tree-server-row")).toHaveLength(5);
  expect(body("Beta").querySelector(".project-tree-continuation")).toBeNull();
  const filter = box.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "web");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(body("Alpha").querySelectorAll(".project-tree-server-row")).toHaveLength(7);
});

test("down only includes stopped sign-in checks and supports filtering and Escape", () => {
  const { box, button, click } = mount({ projects, domains: [domain("web"), domain("login", { failure_reason: 15 })] });
  const trigger = button("Down");
  trigger.focus();
  click(trigger);
  const select = box.querySelector<HTMLSelectElement>('select[aria-label="Issue type"]')!;
  expect(select.textContent).toContain("Stopped after 3 rejections (1)");
  act(() => { select.value = "Connection failed"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(box.querySelectorAll(".work-list li")).toHaveLength(1);
  expect(box.querySelector(".work-list li")!.textContent).toContain("web");
  act(() => { select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(box.querySelector("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Issue } from "../api/queries";
import type { Me, ProjectRow, ServerRow } from "../api/types";
import { setLang } from "../lib/i18n";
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

function mount(data: Record<string, unknown>, cached = true) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  if (cached) for (const key of ["issues", "projects", "servers", "completeness"]) client.setQueryData([key], data[key] ?? []);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "user" }, permissions: ["projects.view"], owner_projects: ["p1"], bo_projects: [] } as unknown as Me;
  act(() => root.render(
    <QueryClientProvider client={client}><MeContext value={me}><MemoryRouter><Overview /></MemoryRouter></MeContext></QueryClientProvider>,
  ));
  onTestFinished(() => { act(() => root.unmount()); client.clear(); box.remove(); vi.unstubAllGlobals(); });
  const button = (text: string) => [...box.querySelectorAll("button")].find((el) => el.textContent?.includes(text))!;
  return { box, button, click: (el: HTMLElement) => act(() => el.click()) };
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

test("the work list comes first, opens on the most urgent tab, and a long list opens with show all", () => {
  const issues = [...Array.from({ length: 7 }, (_, n) => issue("no_ports", "server", `web-${n}`)), issue("domain_expiring", "domain", "gone", "2020-01-01")];
  const { box, button, click } = mount({ projects, servers: [server("web-0", "p1")], issues });
  const list = box.querySelector(".overview")!.firstElementChild!;
  expect(list.querySelector("h2")!.textContent).toBe("To do");
  expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual([expect.stringContaining("goneDomain / SSL expired")]);
  expect(button("Due soon")).toBeUndefined();
  click(button("Needs an update"));
  expect(list.querySelectorAll("li")).toHaveLength(5);
  click(button("Show all 7"));
  expect(list.querySelectorAll("li")).toHaveLength(7);
  expect(list.querySelector("li a")!.getAttribute("href")).toBe("/servers/web-0/edit?section=network");
  expect(list.querySelector("li")!.textContent).toContain("Alpha · An");
});

test("nothing to do is said plainly", () => {
  const { box } = mount({ projects, servers: [server("web", "p1")] });
  expect(box.querySelector(".overview")!.firstElementChild!.textContent).toContain("Nothing to do");
});

test("nothing shows until the list can, so the page does not jump", () => {
  const { box } = mount({}, false);
  expect(box.querySelector('[role="status"]')).not.toBeNull();
  expect(box.querySelector("table")).toBeNull();
});

test("the tree says what is missing, sorts by the most missing, and lists every address", () => {
  const completeness = { p1: { score: 90, missing: 2 }, p2: { score: null, missing: 0 }, p3: { score: 40, missing: 9 } };
  const { box, button, click } = mount({ projects, servers: [server("web", "p1")], completeness });
  const order = () => [...box.querySelectorAll('tbody tr[role="button"] .font-semibold.truncate')].map((el) => el.textContent);
  expect(order()).toEqual(["Alpha", "Beta", "Gamma"]);
  const row = (name: string) => [...box.querySelectorAll('tbody tr[role="button"]')].find((el) => el.textContent!.includes(name))!;
  expect(row("Beta").textContent).toContain("—");
  expect(row("Gamma").querySelector('a[href="/projects/p3?missing=1"]')!.textContent).toBe("9 details missing");
  click(button("Most missing first"));
  expect(order()).toEqual(["Gamma", "Alpha", "Beta"]);
  click(button("Expand all"));
  expect(box.querySelector("tbody td.mono")!.textContent).toBe("10.0.0.110.0.0.2VIP10.0.0.3");
});

test("issue types show counts and filter within a stage", () => {
  const issues = [issue("no_ports", "server", "web"), issue("inactive_contact", "server", "other")];
  const { box } = mount({ projects, issues });
  const select = box.querySelector<HTMLSelectElement>('select[aria-label="Issue type"]')!;
  expect(select.textContent).toContain("No ports declared (1)");
  act(() => { select.value = "no_ports"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(box.querySelectorAll(".work-list li")).toHaveLength(1);
  expect(box.querySelector(".work-list li")!.textContent).toContain("web");
});

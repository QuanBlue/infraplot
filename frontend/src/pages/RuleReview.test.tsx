import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import type { Me, RuleFinding } from "../api/types";
import { RuleSummary } from "../components/RuleSummary";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { RuleReview } from "./RuleReview";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.unstubAllGlobals();
});

const finding = (over: Partial<RuleFinding>): RuleFinding => ({
  key: "k1", kind: "sensitive", severity: "high", detail: "SSH (22)", project_id: "p1", project: "P1 · Shop",
  record_id: "r1", record: "web sg-1", sg: true, rule: "inbound tcp 22 · 0.0.0.0/0", status: "active",
  servers: ["web-01"], editable: true, accepted: null, ...over,
});
const rows = [
  finding({}),
  finding({ key: "k2", kind: "duplicate", severity: "low", detail: "db · tcp 5432", record: "db sg-2", record_id: "r2", project_id: "p2", project: "P2 · Bank", servers: [], editable: false }),
  finding({ key: "k3", kind: "wide", detail: "65535", record: "Firewall CHG-1", record_id: "r3", sg: false, status: "pending", project_id: null, project: "" }),
  finding({ key: "k4", kind: "unknown", severity: "info", detail: "dmz", record: "Firewall CHG-9", accepted: { reason: "Known zone", accepted_by: "an", accepted_at: "2026-12-01T00:00:00Z", expires: "2027-01-01" } }),
];

let address = "";
function Address() {
  const at = useLocation();
  address = at.pathname + at.search;
  return null;
}

function render(url: string, data = rows, content = <RuleReview />) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["rule-review"], data);
  client.setQueryData(["projects"], [{ id: "p1", code: "P1", name: "Shop" }, { id: "p2", code: "P2", name: "Bank" }, { id: "p3", code: "P3", name: "Quiet" }]);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "superadmin" }, permissions: [], owner_projects: [], bo_projects: [] } as unknown as Me;
  cleanups.push(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    HTMLDialogElement.prototype.showModal = show;
  });
  act(() => root.render(<QueryClientProvider client={client}><MeContext.Provider value={me}>
    <MemoryRouter initialEntries={[url]}>{content}<Address /></MemoryRouter>
  </MeContext.Provider></QueryClientProvider>));
  return box;
}
const cards = (box: HTMLElement) => Array.from(box.querySelectorAll("article"), el => el.textContent ?? "");
const levels = (box: HTMLElement) => box.querySelector('[role="group"]')!;
const button = (box: ParentNode, label: string) =>
  Array.from(box.querySelectorAll("button")).find(el => el.textContent?.trim().startsWith(label))!;

test("open findings say what is wrong in words, not by colour", () => {
  const box = render("/rule-review");
  const [ssh, , wide] = cards(box);
  expect(cards(box)).toHaveLength(3);
  expect(ssh).toContain("High");
  expect(ssh).toContain("Any address can reach SSH (22).");
  expect(ssh).toContain("web-01");
  expect(wide).toContain("Any address can reach 65535 ports.");
  expect(wide).toContain("Pending, not yet active");
  expect(button(levels(box), "High").textContent).toContain("2");
  expect(button(levels(box), "Low").textContent).toContain("1");
});

test("filters come from the address, go back to it and reach the export", () => {
  const box = render("/rule-review?project=p1");
  expect(cards(box)).toHaveLength(1);
  act(() => button(levels(box), "High").click());
  expect(address).toBe("/rule-review?project=p1&severity=high");
  expect(box.querySelector("a[download]")!.getAttribute("href")).toBe("/api/v1/rule-review/export?severity=high&project=p1");
  act(() => button(levels(box), "High").click());
  expect(address).toBe("/rule-review?project=p1");
});

test.each([
  ["?severity=low", ["db sg-2"]],
  ["?kind=wide", ["CHG-1"]],
  ["?project=shared", ["CHG-1"]],
  ["?q=WEB-01", ["web sg-1", "CHG-1"]],
  ["?severity=bogus&kind=bogus", ["web sg-1", "db sg-2", "CHG-1"]],
  ["?status=accepted", ["CHG-9"]],
])("filter %s", (query, want) => {
  const found = cards(render("/rule-review" + query));
  expect(found).toHaveLength(want.length);
  want.forEach((text, i) => expect(found[i]).toContain(text));
});

test("accepted findings show who, why and until when", () => {
  const [card] = cards(render("/rule-review?status=accepted"));
  expect(card).toContain("Known zone");
  expect(card).toContain("an");
  expect(card).toContain("returns on 2027-01-01");
  expect(card).toContain("Undo");
});

test("only editors can accept, and view-only cards open the record", () => {
  const box = render("/rule-review?severity=low");
  const card = box.querySelector("article")!;
  expect(button(card, "Accept")).toBeUndefined();
  expect(card.querySelector("a")!.getAttribute("href")).toBe("/projects/p2?tab=network&section=sgs");
});

test("accepting needs a reason and sends it with the date", async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? new Response(null, { status: 204 }) : Response.json(rows));
  vi.stubGlobal("fetch", fetch);
  const box = render("/rule-review?project=p1");
  act(() => button(box.querySelector("article")!, "Accept").click());
  const form = document.querySelector<HTMLFormElement>("dialog form")!;
  const submit = () => act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  field("reason").value = "   ";
  await submit();
  expect(form.textContent).toContain("A reason is required.");
  expect(fetch).not.toHaveBeenCalled();
  field("reason").value = " Bastion host ";
  field("expires").value = "2999-01-01";
  await submit();
  const [url, init] = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(url).toContain("/rule-review/k1");
  expect(JSON.parse(String(init!.body))).toEqual({ reason: "Bastion host", expires: "2999-01-01" });
  expect(document.querySelector("dialog form")).toBeNull();
});

test("the empty state says what was checked and that it is recorded data", () => {
  const box = render("/rule-review", []);
  expect(box.textContent).toContain("No open findings");
  expect(box.textContent).toContain("Checked in the recorded data");
  expect(button(box, "Clear filters")).toBeUndefined();
});

test("a filtered project without findings keeps its name and can be cleared", () => {
  const box = render("/rule-review?project=p3");
  expect(box.textContent).toContain("P3 · Quiet");
  expect(box.textContent).toContain("No findings match the filters");
  act(() => button(box, "Clear filters").click());
  expect(cards(box)).toHaveLength(3);
});

test("the project summary counts open findings and links to the filtered page", () => {
  const box = render("/", rows, <RuleSummary project="p1" />);
  expect(box.textContent).toContain("1 open · 1 high or critical");
  expect(box.querySelector("a")!.getAttribute("href")).toBe("/rule-review?project=p1");
});

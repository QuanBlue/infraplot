import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { CompletenessReport, Me } from "../api/types";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { CompletenessCard, CompletenessScore } from "./Completeness";

const report: CompletenessReport = {
  score: 44,
  sections: [{ section: "project", passed: 3, applicable: 5 }, { section: "servers", passed: 6, applicable: 8 }],
  missing: [
    { field: "owner", record: null }, { field: "map", record: null }, { field: "docs", record: null },
    { field: "ports", record: "s1" }, { field: "os", record: "s1" }, { field: "review", record: "s1" }, { field: "expiry", record: "d1" },
  ],
  marks: [{ field: "ip", record: "s1", reason: "No network yet" }],
};

function mount(node: ReactNode, { owner = true, data = report }: { owner?: boolean; data?: CompletenessReport } = {}) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async (_url: string, options: RequestInit) =>
    options.method === "PUT" ? new Response(null, { status: 204 }) : Response.json(data));
  vi.stubGlobal("fetch", fetch);
  HTMLDialogElement.prototype.showModal ??= function show(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["completeness", "p1"], data);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "user" }, permissions: [], owner_projects: owner ? ["p1"] : [], bo_projects: [] } as unknown as Me;
  act(() => root.render(
    <QueryClientProvider client={client}><MeContext value={me}><MemoryRouter>{node}</MemoryRouter></MeContext></QueryClientProvider>,
  ));
  onTestFinished(() => { act(() => root.unmount()); client.clear(); box.remove(); vi.unstubAllGlobals(); });
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent) === label)!;
  const puts = () => fetch.mock.calls.filter(([, options]) => options.method === "PUT")
    .map(([url, options]) => [url, JSON.parse(options.body as string)]);
  return { box, button, puts };
}

const card = (more = {}) => (
  <CompletenessCard projectId="p1" servers={[{ id: "s1", name: "web" }]} domains={[{ id: "d1", name: "shop.vn" }]} defaultOpen {...more} />
);

test("a score says its number in words, and nothing applicable is a dash", () => {
  const scores = [{ score: 72, missing: 5 }, { score: null, missing: 0 }, { score: 100, missing: 0 }, undefined];
  const { box } = mount(scores.map((summary, index) => <p key={index}><CompletenessScore summary={summary} /></p>));
  expect([...box.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
    "72%Data 72% complete, 5 missing", "—Data: nothing applies", "100%Data is complete", "",
  ]);
});

test("every gap links to where it is filled in", () => {
  const onCreateMap = vi.fn();
  const { box, button } = mount(card({ onCreateMap }));
  expect([...box.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
    "/projects/p1?tab=settings", "/projects/p1?tab=docs", "/servers/s1/edit?section=network",
    "/servers/s1/edit?section=specs", "/servers/s1", "/projects/p1?domain=d1",
  ]);
  expect(box.textContent).toContain("Project 3/5");
  act(() => button("Create").click());
  expect(onCreateMap).toHaveBeenCalledOnce();
});

test("viewers see what is missing but cannot mark or undo", () => {
  const { box, button } = mount(card(), { owner: false });
  expect(box.querySelector('a[href="/servers/s1"]')).not.toBeNull();
  expect(box.querySelector('a[href*="edit"], a[href*="settings"]')).toBeNull();
  expect(box.textContent).toContain("IP address · web");
  expect([...box.querySelectorAll("button")].filter((el) => /applicable|undo/i.test(el.getAttribute("aria-label") ?? ""))).toEqual([]);
  expect(button("Create")).toBeUndefined();
});

test("one record or the whole project can be marked with a reason, and undone", async () => {
  const { button, puts } = mount(card());
  const path = "/api/v1/projects/p1/completeness";
  act(() => button("Not applicable to web: Operating system").click());
  const reason = document.querySelector<HTMLInputElement>('dialog [name="reason"]')!;
  expect(document.querySelector("dialog")!.textContent).toContain("Operating system · web");
  act(() => { reason.value = "Appliance"; });
  await act(async () => { document.querySelector<HTMLFormElement>("dialog form")!.requestSubmit(); });
  await act(async () => { await vi.waitFor(() => expect(puts()).toHaveLength(1)); });
  expect(puts()[0]).toEqual([path, { field: "os", record: "s1", not_applicable: true, reason: "Appliance" }]);
  await act(async () => { await vi.waitFor(() => expect(document.querySelector("dialog")).toBeNull()); });

  act(() => button("Not applicable to the whole project: Operating system").click());
  await act(async () => { document.querySelector<HTMLFormElement>("dialog form")!.requestSubmit(); });
  await act(async () => { await vi.waitFor(() => expect(puts()).toHaveLength(2)); });
  expect(puts()[1]![1]).toEqual({ field: "os", record: null, not_applicable: true, reason: "" });

  await act(async () => { button("Undo: IP address, web").click(); });
  expect(puts()[2]![1]).toEqual({ field: "ip", record: "s1", not_applicable: false, reason: "" });
});

test("a complete project has nothing to open", () => {
  const { box } = mount(card(), { data: { score: 100, sections: [{ section: "project", passed: 5, applicable: 5 }], missing: [], marks: [] } });
  expect(box.textContent).toContain("100%");
  expect(box.querySelector("a")).toBeNull();
  expect(box.querySelector("button")!.className).toContain("invisible");
});

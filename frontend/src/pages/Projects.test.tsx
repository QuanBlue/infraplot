import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Me, ProjectRow } from "../api/types";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { Projects } from "./Projects";

const projects = [
  { id: "alpha", name: "Alpha", code: "A1", category: "Platform", servers: 2, domains: 3, owner: "Lan", maps: 1 },
  { id: "beta", name: "Beta", code: "B2", category: "Platform", servers: 5, domains: 1, owner: "Bình", maps: 0 },
].map((project) => ({ ...project, archived: false, updated_at: "2026-12-31" })) as ProjectRow[];

function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname}{search}</output>;
}

function mount(editable = true) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const fetch = vi.fn((_path: string, init?: RequestInit) =>
    Promise.resolve(Response.json(init?.method === "PATCH" ? { updated: 2 } : [])),
  );
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["projects"], projects);
  client.setQueryData(["projects/trash"], []);
  client.setQueryData(["completeness"], { alpha: { score: 95, missing: 1 } });
  const me: Me = {
    user: {
      id: "project-tree-test", role: "user", username: "tester", name: "Tester", email: "",
      avatar_version: 0, must_change_password: false, two_factor: false, receive_emails: false,
    },
    next_step: null,
    permissions: editable ? ["projects.view", "projects.edit"] : ["projects.view"],
    owner_projects: [], bo_projects: [],
  };
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  act(() => root.render(
    <QueryClientProvider client={client}>
      <MeContext value={me}><MemoryRouter initialEntries={["/projects"]}><Projects /><Location /></MemoryRouter></MeContext>
    </QueryClientProvider>,
  ));
  onTestFinished(() => {
    act(() => root.unmount());
    client.clear();
    box.remove();
    localStorage.removeItem("infraplot-table-v1-projects-project-tree-test");
    HTMLDialogElement.prototype.showModal = showModal;
    vi.unstubAllGlobals();
  });
  return {
    box, fetch,
    button: (text: string) => [...box.querySelectorAll("button")].find(
      (el) => el.getAttribute("aria-label") === text || el.textContent === text,
    )!,
    click: (el: HTMLElement) => act(() => el.click()),
    input: (selector: string, value: string) => act(() => {
      const el = box.querySelector<HTMLInputElement>(selector)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }),
    submit: () => act(async () => {
      box.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }),
  };
}

test("group disclosure toggles the project links and sums the visible search results", () => {
  const { box, click, input } = mount();
  const toggle = box.querySelector<HTMLButtonElement>('.project-tree button[aria-expanded]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(box.querySelector('[title="2 projects"] .sr-only')?.textContent).toBe("2 projects");
  expect(box.querySelector('[title="7 servers"]')).not.toBeNull();
  expect(box.querySelector('[title="4 domains"]')).not.toBeNull();
  click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(box.querySelector('a[href="/projects/alpha"]')).toBeNull();
  click(toggle);
  expect(box.querySelector('a[href="/projects/alpha?missing=1"]')).not.toBeNull();
  input('[type="search"]', "Alpha");
  expect(box.querySelector('a[href="/projects/beta"]')).toBeNull();
  expect(box.querySelector('[title="1 project"]')).not.toBeNull();
  expect(box.querySelector('[title="7 servers"]')).toBeNull();
  expect(box.querySelector('[title="4 domains"]')).toBeNull();
  expect(box.querySelectorAll('[title="2 servers"]')).toHaveLength(2);
  expect(box.querySelectorAll('[title="3 domains"]')).toHaveLength(2);
});

test("the tree names each person column once and keeps empty places lined up", () => {
  const { box, button, click } = mount();
  const head = () => [...box.querySelectorAll(".project-tree-head .project-tree-fact")].map((el) => el.textContent);
  const values = () => [...box.querySelectorAll(".project-tree-row--child")].map((row) =>
    [...row.querySelectorAll(".project-tree-fact-value")].map((el) => el.textContent));
  expect(head()).toEqual(["Owner", "PM", "Infra BO", "App BO", "Updated"]);
  expect(values().map((row) => row.slice(0, 4))).toEqual([["Lan", "—", "Unassigned", "—"], ["Bình", "—", "Unassigned", "—"]]);
  click(button("Table options"));
  const owner = [...box.querySelectorAll("dialog label")].find((el) => el.textContent === "Owner")!;
  click(owner.querySelector("input")!);
  expect(head()).toEqual(["Infra BO", "App BO", "Updated"]);
  expect(values()[0]).toHaveLength(3);
});

test("grouped sorting reorders projects within each group", () => {
  const { box, button, click } = mount();
  click(button("Sort projects"));
  const descending = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent === "Servers ↓")!;
  click(descending);
  const links = [...box.querySelectorAll(".project-tree-row--child > a")];
  expect(links.map((link) => link.getAttribute("href"))).toEqual(["/projects/beta", "/projects/alpha"]);
});

test("grouped rows keep column selection, rename, and settings", async () => {
  const { box, button, click, input, submit, fetch } = mount();
  click(button("Table options"));
  const codeColumn = [...box.querySelectorAll("dialog label")].find((el) => el.textContent === "Code")!;
  click(codeColumn.querySelector("input")!);
  expect(box.querySelector('.project-tree [title="A1"]')).toBeNull();
  click(button("Close"));

  click(button("Alpha settings"));
  expect(box.querySelector("output")?.textContent).toBe("/projects/alpha?tab=settings");
  click(button("Rename group Platform"));
  input("#rename-proj-group", "Infrastructure");
  await submit();
  expect(fetch).toHaveBeenCalledWith("/api/v1/projects/categories/rename", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ from: "Platform", to: "Infrastructure" }),
  }));
});

test("a project manager can change its group", async () => {
  const { button, click, input, submit, fetch } = mount();
  click(button("Change group / category"));
  input("#quick-proj-cat", "Internal");
  await submit();
  expect(fetch).toHaveBeenCalledWith("/api/v1/projects/alpha/category", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ category: "Internal" }),
  }));
});

test("viewers have project links without management actions", () => {
  const { box, button, click } = mount(false);
  expect(button("Rename group Platform")).toBeUndefined();
  expect(button("Change group / category")).toBeUndefined();
  expect(button("Alpha settings")).toBeUndefined();
  expect(box.querySelector('a[href="/projects/alpha"]')).not.toBeNull();
  click(button("List"));
  expect(box.querySelector(".project-tree")).toBeNull();
  expect(box.querySelector("table")).not.toBeNull();
});

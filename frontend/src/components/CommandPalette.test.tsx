import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me, Permission, SearchHit } from "../api/types";
import { getLang, setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { CommandPalette, type PalettePage } from "./CommandPalette";

const cleanups: (() => void)[] = [];
const dialogs = HTMLDialogElement.prototype;
const { showModal, close } = dialogs;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  dialogs.showModal = function () { this.open = true; };
  dialogs.close = function () { this.open = false; };
  setLang("en");
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  Object.assign(dialogs, { showModal, close });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const PAGES: PalettePage[] = [
  { path: "/projects", name: "Projects", icon: "folder" },
  { path: "/domains", name: "Domains & SSL", icon: "key" },
];
const hit = (entity: string, id: string, over: Partial<SearchHit> = {}): SearchHit =>
  ({ entity, id, name: `${entity} ${id}`, detail: "", tags: [], ...over });

type Person = { permissions?: Permission[]; owner?: string[] };

/** The palette with its opener, as in the shell. `answer` gives the hits for each query. */
function render(answer: (q: string) => SearchHit[] | Promise<SearchHit[]> = () => [], { permissions = [], owner = [] }: Person = {}) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const at = new URL(url, "https://example.org");
    if (!at.pathname.endsWith("/search")) return new Response("[]");
    const q = at.searchParams.get("q")!;
    asked.push(q);
    return new Response(JSON.stringify(await answer(q)));
  }));
  function Page() {
    const [open, setOpen] = useState(false);
    return <>
      <button type="button" onClick={() => setOpen(true)}>Search</button>
      <CommandPalette open={open} pages={PAGES} dark={false} onClose={() => setOpen(false)} />
    </>;
  }
  const me = { user: { id: "me", role: "user" }, permissions, owner_projects: owner, bo_projects: [] } as unknown as Me;
  const router = createMemoryRouter([{ path: "*", element: <Page /> }], { initialEntries: ["/start"] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  act(() => root.render(<QueryClientProvider client={client}><MeContext value={me}><RouterProvider router={router} /></MeContext></QueryClientProvider>));
  cleanups.push(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
  });
  const opener = box.querySelector("button")!;
  const input = () => box.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const show = () => {
    opener.focus();
    act(() => opener.click());
  };
  show();
  return {
    box, opener, asked, input, show,
    address: () => router.state.location.pathname + router.state.location.search,
    options: () => Array.from(box.querySelectorAll('[role="option"]'), (el) => el.querySelector(".cmdk-name")!.textContent),
    active: () => {
      const el = document.getElementById(input().getAttribute("aria-activedescendant") ?? "");
      expect(el?.getAttribute("aria-selected")).toBe("true");
      expect(box.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
      return el!.querySelector(".cmdk-name")!.textContent;
    },
    type: (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    }),
    press: (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      act(() => void input().dispatchEvent(event));
      return event;
    },
  };
}
/** Lets the typing pause pass, then the request. React renders between the two. */
const wait = async () => {
  for (let i = 0; i < 3; i++) await act(() => vi.advanceTimersByTimeAsync(200));
};

test("commands follow the person's permissions", () => {
  const creates = (person: Person) => {
    const page = render(undefined, person);
    const names = page.options().filter((name) => /^(Add|Create)/.test(name!));
    cleanups.pop()!();
    return names;
  };
  const [server, project, domain, firewall, vulnerability] =
    ["Add server", "Create project", "Add domain, SSL or license", "Add firewall rule", "Add vulnerability"];
  expect(creates({})).toEqual([]);
  expect(creates({ permissions: ["projects.view", "vulnerabilities.view", "networks.view"] })).toEqual([]);
  expect(creates({ permissions: ["projects.edit"] })).toEqual([project, domain]);
  expect(creates({ permissions: ["servers.edit"] })).toEqual([server, domain, firewall]);
  expect(creates({ permissions: ["networks.edit"] })).toEqual([firewall]);
  expect(creates({ permissions: ["vulnerabilities.edit"] })).toEqual([vulnerability]);
  expect(creates({ owner: ["p1"] })).toEqual([server, domain, firewall, vulnerability]);
});

test("arrows, Home and End move through the list and Enter runs the choice", () => {
  const page = render();
  const all = page.options();
  expect(all).toEqual(["Projects", "Domains & SSL", "Switch to dark mode", "Switch to Vietnamese (Tiếng Việt)"]);
  expect(page.active()).toBe(all[0]);
  page.press("ArrowDown");
  expect(page.active()).toBe(all[1]);
  expect(page.press("End").defaultPrevented).toBe(true);
  expect(page.active()).toBe(all[3]);
  page.press("ArrowDown");
  expect(page.active()).toBe(all[0]);
  page.press("ArrowUp");
  expect(page.active()).toBe(all[3]);
  page.press("Home");
  expect(page.active()).toBe(all[0]);
  // Selecting text in the field and composing Vietnamese keep their keys.
  expect(page.press("End", { shiftKey: true }).defaultPrevented).toBe(false);
  page.press("Enter", { isComposing: true });
  expect(page.address()).toBe("/start");
  page.press("ArrowDown");
  page.press("Enter");
  expect(page.address()).toBe("/domains");
  expect(page.input()).toBeNull();
});

test("closing returns the focus, and roles describe the list", () => {
  const page = render();
  expect(document.activeElement).toBe(page.input());
  const list = document.getElementById(page.input().getAttribute("aria-controls")!)!;
  expect(list.getAttribute("role")).toBe("listbox");
  for (const group of list.querySelectorAll('[role="group"]')) {
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBeTruthy();
  }
  const cancel = new Event("cancel", { cancelable: true });
  act(() => void page.box.querySelector("dialog")!.dispatchEvent(cancel));
  expect(page.input()).toBeNull();
  expect(document.activeElement).toBe(page.opener);
});

test("every result opens its record", async () => {
  const hits = [
    hit("server", "s"), hit("project", "p"), hit("asset", "a"), hit("vulnerability", "v", { project_id: "p1" }),
    hit("domain", "d1", { project_id: "p1" }), hit("domain", "d2"),
    hit("doc", "o", { project_id: "p1" }), hit("vpc", "n", { project_id: "p1" }),
    hit("security_group", "g1", { project_id: "mine" }), hit("security_group", "g2", { project_id: "p1" }),
    hit("firewall", "f1", { project_id: "mine" }),
    hit("firewall", "f2", { project_id: "p1", name: "LAN → 10.0.0.1 · 443" }),
    hit("firewall", "f3", { name: "10.0.0.0/8 → web" }),
  ];
  const page = render(() => hits, { owner: ["mine"] });
  const seen: string[] = [];
  for (const index of hits.keys()) {
    if (index) page.show();
    page.type("zz");
    await wait();
    expect(page.options()).toHaveLength(hits.length);
    act(() => page.box.querySelectorAll<HTMLElement>('[role="option"]')[index]!.click());
    seen.push(page.address());
  }
  expect(seen).toEqual([
    "/servers/s", "/projects/p", "/assets/a", "/vulnerabilities/v",
    "/domains?open=d1", "/domains?open=d2",
    "/projects/p1?tab=docs&doc=o", "/projects/p1?tab=network&section=vpcs",
    "/projects/mine?tab=network&section=sgs&edit=g1", "/projects/p1?tab=network&section=sgs",
    "/projects/mine?tab=network&section=firewall&edit=f1",
    "/firewall?fw.q=LAN+10.0.0.1+443&fw.project=p1", "/firewall?fw.q=10.0.0.0%2F8+web",
  ]);
});

test("results are grouped, labelled in words and marked without accents", async () => {
  const page = render(() => [
    hit("vulnerability", "v", { name: "Lỗi Đăng nhập", detail: "ONE-V-001", tags: ["high", "in_progress"] }),
    hit("firewall", "f", { detail: "TCP", tags: ["pending"] }),
    hit("domain", "d", { detail: "10.0.0.1", tags: ["ssl"], project_id: "p1" }),
  ]);
  page.type("dang nhap");
  await wait();
  expect(Array.from(page.box.querySelectorAll(".cmd-group"), (el) => el.textContent))
    .toEqual(["Vulnerabilities", "Firewall & NAT", "Domains, SSL & licenses"]);
  const [vulnerability, firewall, domain] = Array.from(page.box.querySelectorAll('[role="option"]'), (el) => el.textContent);
  expect(vulnerability).toContain("High");
  expect(vulnerability).toContain("In progress");
  expect(firewall).toContain("Shared · TCP");
  expect(firewall).toContain("Pending");
  expect(domain).toContain("SSL");
  expect(domain).not.toContain("Shared");
  expect(Array.from(page.box.querySelectorAll("mark"), (el) => el.textContent)).toEqual(["Đăng", "nhập"]);
  expect(page.box.querySelector('[role="status"]')!.textContent).toBe("3 results");
});

test("Enter never opens a result of the previous search", async () => {
  const page = render((q) => [hit("server", q)]);
  page.type("web");
  await wait();
  expect(page.options()).toEqual(["server web"]);
  page.type("qdb");
  page.press("Enter");
  expect(page.address()).toBe("/start");
  // The old result stays on screen meanwhile, so the list does not jump.
  expect(page.options()).toEqual(["server web"]);
  await wait();
  expect(page.address()).toBe("/servers/qdb");
  expect(page.asked).toEqual(["web", "qdb"]);
});

test("nothing found and a failed search are different", async () => {
  let fail = false;
  const page = render(() => {
    if (fail) throw new Error("offline");
    return [];
  });
  page.type("zzz");
  expect(page.box.querySelector('[role="status"]')!.textContent).toBe("Searching…");
  await wait();
  expect(page.box.textContent).toContain('No results for "zzz"');
  fail = true;
  page.type("zzzz");
  await wait();
  expect(page.box.textContent).toContain("Could not search records");
  expect(page.box.textContent).not.toContain("No results for");
  fail = false;
  act(() => Array.from(page.box.querySelectorAll("button")).find((el) => el.textContent === "Retry")!.click());
  await wait();
  expect(page.box.textContent).toContain('No results for "zzzz"');
});

test("theme, language and create commands work", async () => {
  const page = render(undefined, { permissions: ["servers.edit", "projects.edit"] });
  page.type("dark");
  expect(page.options()).toEqual(["Switch to dark mode"]);
  page.press("Enter");
  expect(document.documentElement.classList.contains("theme-dark")).toBe(true);
  document.documentElement.classList.remove("theme-dark");

  page.show();
  page.type("vietnamese");
  page.press("Enter");
  expect(getLang()).toBe("vi");
  page.show();
  page.type("tao du an");
  expect(page.options()).toEqual(["Tạo dự án"]);
  page.press("Enter");
  expect(page.address()).toBe("/projects?new");

  page.show();
  page.type("luat firewall");
  page.press("Enter");
  vi.useRealTimers();
  // The form is a file of its own, loaded on demand.
  for (let i = 0; i < 100 && !page.box.querySelector("dialog form"); i++) await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(page.box.querySelector("dialog form")).not.toBeNull();
  expect(page.address()).toBe("/projects?new");
  expect(page.box.querySelector(".cmdk")).toBeNull();
}, 10_000);

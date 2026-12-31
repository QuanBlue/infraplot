import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Me } from "../api/types";
import { useTableQuery, useTableTab } from "../lib/tableQuery";
import { MeContext } from "../me";
import { Assets } from "../pages/Assets";
import { Projects } from "../pages/Projects";
import { Firewall } from "../pages/Firewall";
import { Servers } from "../pages/Servers";
import { SearchInput } from "./SearchInput";

const me: Me = {
  user: {
    id: "me", username: "me", name: "Me", email: "me@example.com", role: "superadmin",
    must_change_password: false, two_factor: false, receive_emails: false, avatar_version: 0,
  },
  next_step: null,
  permissions: ["servers.edit", "projects.edit", "networks.edit", "assets.view", "assets.edit"],
  owner_projects: [],
  bo_projects: [],
};

function setup(data: Record<string, unknown> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  localStorage.clear();
  const box = document.body.appendChild(document.createElement("div"));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  for (const [key, value] of Object.entries(data)) client.setQueryData(JSON.parse(key), value);
  let root = createRoot(box);
  let router!: ReturnType<typeof createMemoryRouter>;
  const open = async (element: ReactNode, entries: string[]) => {
    await act(async () => root.unmount());
    root = createRoot(box);
    router = createMemoryRouter([{ path: "*", element }], { initialEntries: entries });
    await act(async () => root.render(
      <QueryClientProvider client={client}><MeContext value={me}><RouterProvider router={router} /></MeContext></QueryClientProvider>,
    ));
  };
  onTestFinished(async () => {
    await act(async () => root.unmount());
    box.remove();
    client.clear();
    localStorage.clear();
    HTMLDialogElement.prototype.showModal = showModal;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const input = (selector: string, text: string) => {
    const field = box.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const click = async (name: string) => {
    const button = Array.from(box.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === name || b.textContent === name);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  const column = async (name: string) => {
    const label = Array.from(box.querySelectorAll("dialog label")).find((l) => l.textContent?.trim() === name);
    expect(label, name).toBeDefined();
    await act(async () => label!.querySelector("input")!.click());
  };
  return {
    box, click, column, fetch, input, open,
    router: () => router,
    search: () => router.state.location.search,
    /** Width of every row, counted in columns: header first, then the distinct body widths. */
    widths: () => {
      const table = box.querySelector("table")!;
      const width = (row: HTMLTableRowElement) => Array.from(row.cells).reduce((sum, cell) => sum + cell.colSpan, 0);
      return [width(table.tHead!.rows[0]!), ...new Set(Array.from(table.tBodies).flatMap((body) => Array.from(body.rows, width)))];
    },
    head: () => Array.from(box.querySelectorAll("thead th"), (th) => th.textContent).filter(Boolean),
  };
}

const server = (id: string, extra = {}) => ({
  id, name: `web-${id}`, vmid: "1", project_id: "p", project_name: "Pay", role: "App", environment: "production",
  status: "active", primary_ip: "10.0.0.1", ips: "10.0.0.1", vip_ip: "", elastic_ip: "", services: "", bandwidth: "", server_group_id: null, ...extra,
});
const rule = (id: string, extra = {}) => ({
  id, project_id: "p", project: "PAY", project_name: "Pay", direction: "inbound", action: "allow", source: `10.0.0.${id}`,
  destination: "app", port: "443", protocol: "tcp", nat_public: "", nat_private: "", status: "active", ticket: "", requester: "", note: "", ...extra,
});

function Probe({ prefix }: { prefix: string }) {
  const state = useTableQuery(prefix, { q: null, status: ["on", "off"] }, ["name", "age"], { key: "name", dir: "asc" });
  const [tab, setTab] = useTableTab("view", ["one", "two"]);
  const { sort } = state.control;
  return (
    <section id={prefix || "root"}>
      <output>{JSON.stringify([state.values.q, state.values.status, sort && `${sort.key}.${sort.dir}`, state.pagination.page, state.pagination.pageSize, tab])}</output>
      <SearchInput value={state.values.q} onSearch={(q) => state.update({ q })} />
      <button onClick={() => state.update({ status: "off" })}>{prefix}off</button>
      <button onClick={() => state.control.onSort(null)}>{prefix}unsorted</button>
      <button onClick={() => state.control.onSort({ key: "name", dir: "asc" })}>{prefix}default sort</button>
      <button onClick={() => state.pagination.setPage(2)}>{prefix}page 3</button>
      <button onClick={() => state.pagination.setPageSize(50)}>{prefix}size 50</button>
      <button onClick={() => state.update({ q: "", status: "" })}>{prefix}clear</button>
      <button onClick={() => setTab("two")}>{prefix}tab two</button>
    </section>
  );
}

test("URL state round-trips, leaves defaults out, resets the page and keeps other parameters", async () => {
  const { box, click, open, router, search } = setup();
  const shown = (id = "a.") => JSON.parse(box.querySelector(`[id="${id}"] output`)!.textContent!);
  await open(<><Probe prefix="a." /><Probe prefix="b." /></>, ["/start", "/list?tab=servers&id=7&b.q=other"]);
  expect(shown()).toEqual(["", "", "name.asc", 0, 25, "one"]);
  await click("a.page 3");
  expect(search()).toBe("?tab=servers&id=7&b.q=other&a.page=3");
  await click("a.off");
  await click("a.unsorted");
  await click("a.page 3");
  await click("a.size 50");
  expect(Object.fromEntries(new URLSearchParams(search()))).toEqual({
    tab: "servers", id: "7", "b.q": "other", "a.status": "off", "a.sort": "none", "a.size": "50",
  });
  await open(<><Probe prefix="a." /><Probe prefix="b." /></>, ["/start", "/list" + search()]);
  expect(shown()).toEqual(["", "off", null, 0, 50, "one"]);
  expect(shown("b.")).toEqual(["other", "", "name.asc", 0, 25, "one"]);
  await click("a.clear");
  await click("a.default sort");
  expect(Object.fromEntries(new URLSearchParams(search()))).toEqual({ tab: "servers", id: "7", "b.q": "other", "a.size": "50" });
  // Filters replaced this entry; a tab adds one, so Back returns to the previous tab and then leaves the page.
  await click("a.tab two");
  expect(shown()[5]).toBe("two");
  await act(async () => { await router().navigate(-1); });
  expect(shown()[5]).toBe("one");
  await act(async () => { await router().navigate(-1); });
  expect(router().state.location.pathname).toBe("/start");
});

test.each(["status=bad", "sort=bad.asc", "sort=name.up", "sort=name.asc.x", "page=0", "page=-1", "page=1.5", "page=99999999999999999999", "size=7", "size=abc", "view=bad"])(
  "invalid ?%s falls back to the default", async (query) => {
    const { box, open } = setup();
    await open(<Probe prefix="" />, ["/?" + query]);
    expect(JSON.parse(box.querySelector("output")!.textContent!)).toEqual(["", "", "name.asc", 0, 25, "one"]);
  },
);

test("search text appears at once, before the router commits the new URL", async () => {
  const { box, input, open, search } = setup();
  await open(<Probe prefix="" />, ["/"]);
  const field = box.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    input("input", "ti");
    expect(field.value).toBe("ti");
    input("input", "tiế");
    expect(field.value).toBe("tiế");
  });
  expect(field.value).toBe("tiế");
  expect(new URLSearchParams(search()).get("q")).toBe("tiế");
  await act(async () => Array.from(box.querySelectorAll("button")).find((b) => b.textContent === "clear")!.click());
  expect(field.value).toBe("");
});

test("flat server table hides, restores and spans columns, and exports the same data", async () => {
  const { box, click, column, fetch, head, open, widths } = setup({
    '["servers"]': [
      server("a", { owner_id: "c1", owner: "Trần Mai An", owner_account: "tranmaian" }),
      server("b", { project_id: "q", project_name: "Shop" }),
    ],
  });
  localStorage.setItem("infraplot-group-servers", "1");
  localStorage.setItem("infraplot-hidden-columns", "specs func");
  await open(<Servers />, ["/servers?status=active"]);
  // The previous column picker's choices carry over; its "specs" also covered bandwidth.
  expect(head()).toEqual(["Name", "IP / VIP", "VMID", "Project", "Services", "Env", "Status"]);
  expect(box.querySelectorAll(".group-row")).toHaveLength(2);
  expect(widths()).toEqual([8, 8]);
  const exported = async () => {
    fetch.mockClear();
    await click("Export");
    await act(async () => Array.from(document.querySelectorAll<HTMLElement>("button, [role=menuitem]")).find((b) => /excel|xlsx/i.test(b.textContent ?? ""))!.click());
    const call = fetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(call).toBeDefined();
    return call![1]!.body;
  };
  const before = await exported();
  await click("Table options");
  expect(Array.from(box.querySelectorAll("dialog label"), (l) => l.textContent?.trim())).not.toContain("Name");
  await column("IP / VIP");
  await column("Status");
  expect(head()).toEqual(["Name", "VMID", "Project", "Services", "Env"]);
  expect(widths()).toEqual([6, 6]);
  await click("Close");
  expect(await exported()).toBe(before);
  await click("Table options");
  await click("Reset to default");
  expect(widths()).toEqual([11, 11]);
  await column("Owner");
  expect(widths()).toEqual([12, 12]);
  expect(box.querySelector('.person-trigger[title="Trần Mai An"]')?.textContent).toBe("tranmaian");
});

test("project server table keeps group rows aligned and its filters apart from the page's own", async () => {
  const { box, click, column, input, open, search, widths } = setup({
    '["servers"]': [server("a")],
    '["project-server-groups","p"]': [{ id: "g", name: "Empty", icon: "server", note: "", sort_order: 0 }],
  });
  await open(<Servers projectId="p" />, ["/projects/p?tab=servers&q=outer&status=retired"]);
  expect(box.querySelector<HTMLInputElement>('[type="search"]')!.value).toBe("");
  expect(widths()).toEqual([7, 7]);
  await click("Table options");
  await column("Group");
  await column("Specs");
  expect(widths()).toEqual([5, 5]);
  await click("Close");
  await act(async () => input('[type="search"]', "web"));
  expect(search()).toBe("?tab=servers&q=outer&status=retired&servers.q=web");
});

test("firewall filters survive a reload and an unknown project falls back to all", async () => {
  const { box, click, input, open, search } = setup({
    '["firewall"]': [rule("1"), rule("2", { status: "draft" })],
    '["projects"]': [{ id: "p", code: "PAY", name: "Pay" }],
  });
  await open(<Firewall />, ["/firewall?fw.project=gone&fw.status=draft&edit=9"]);
  expect(box.querySelectorAll("tbody tr")).toHaveLength(1);
  await act(async () => input('[type="search"]', "10.0.0.2"));
  expect(search()).toBe("?fw.status=draft&edit=9&fw.q=10.0.0.2");
  await open(<Firewall />, ["/firewall" + search()]);
  expect(box.querySelector("tbody")!.textContent).toContain("10.0.0.2");
  await click("Clear");
  expect(search()).toBe("?edit=9");
  expect(box.querySelectorAll("tbody tr")).toHaveLength(2);
});

test("opening and closing a device keeps the list filters", async () => {
  const { box, open, router, search } = setup({
    '["assets"]': [{ id: "x", tag: "PC-1", type: "Laptop", model: "T14", serial: "", holder: null, department: null, status: "in_stock", warranty_until: null }],
  });
  await open(<Assets />, ["/assets?assets.q=pc&assets.sort=tag.desc"]);
  await act(async () => box.querySelector<HTMLElement>("tbody tr")!.click());
  expect(router().state.location.pathname).toBe("/assets/x");
  expect(search()).toBe("?assets.q=pc&assets.sort=tag.desc");
});

const key = "infraplot-table-v1-firewall-me";
const rules = { '["firewall"]': [rule("1"), rule("2", { status: "draft" })], '["projects"]': [] };

test.each(["{broken", "null", "7", "[]", '{"views":"x","hidden":{"a":1},"compact":"yes"}', '{"views":[null,{"name":" "},{"name":"No filters"}]}'])(
  "damaged saved options %s are ignored", async (raw) => {
    const { box, click, open, widths } = setup(rules);
    localStorage.setItem(key, raw);
    await open(<Firewall />, ["/firewall"]);
    expect(widths()).toEqual([9, 9]);
    expect(box.querySelector(".dense-rows")).toBeNull();
    await click("Table options");
    expect(box.querySelector('dialog [aria-label^="Delete "]')).toBeNull();
    await click("Compact");
    expect(box.querySelector(".dense-rows")).toBeTruthy();
  },
);

test("a filter saved before newer filters existed still applies, with the rest at their defaults", async () => {
  const { click, open, search } = setup(rules);
  localStorage.setItem(key, JSON.stringify({ views: [{ name: "Drafts", filters: { status: "draft", gone: "x" } }] }));
  await open(<Firewall />, ["/firewall?fw.q=10.0&fw.sort=port.desc&fw.page=2&edit=9"]);
  await click("Table options");
  await click("Drafts");
  expect(new URLSearchParams(search()).toString()).toBe("edit=9&fw.status=draft");
});

test("saving in one tab keeps a filter another tab saved meanwhile", async () => {
  const { click, input, open } = setup(rules);
  await open(<Firewall />, ["/firewall?fw.status=draft"]);
  await click("Table options");
  localStorage.setItem(key, JSON.stringify({ hidden: ["nat"], views: [{ name: "Other tab", filters: {} }] }));
  await act(async () => input('[aria-label="Filter name"]', "Mine"));
  await click("Save filters");
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.views.map((v: { name: string }) => v.name)).toEqual(["Other tab", "Mine"]);
  expect(saved.hidden).toEqual(["nat"]);
});

test("blocked storage still changes the table and says the change is temporary", async () => {
  const { box, click, column, open, widths } = setup(rules);
  await open(<Firewall />, ["/firewall"]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  await click("Table options");
  expect(box.querySelector('dialog [role="status"]')!.textContent).toContain("saved in this browser");
  await column("NAT");
  await column("Ticket");
  expect(widths()).toEqual([7, 7]);
  expect(box.querySelector('dialog [role="status"]')!.textContent).toContain("temporary");
});


test("project people can be found by account or Vietnamese full name", async () => {
  const { box, open } = setup({
    '["projects"]': [
      { id: "p1", code: "PAY", name: "Payments", archived: false, owner_id: "c1", owner: "Trần Mai An", owner_account: "tranmaian", servers: 0, domains: 0, maps: 0 },
      { id: "p2", code: "NEWS", name: "News", archived: false, owner_id: "c2", owner: "Team Blue", servers: 0, domains: 0, maps: 0 },
    ],
  });
  for (const query of ["tranmaian", "Trần Mai An", "tran mai an"]) {
    await open(<Projects />, [`/projects?projects.q=${encodeURIComponent(query)}`]);
    const account = Array.from(box.querySelectorAll(".person-trigger")).find((el) => el.textContent === "tranmaian");
    expect(account?.getAttribute("title")).toBe("Trần Mai An");
    expect(box.textContent).toContain("Payments");
    expect(box.textContent).not.toContain("News");
  }
});

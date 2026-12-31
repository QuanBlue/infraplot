import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { DomainRow, Me } from "../api/types";
import { History } from "../components/History";
import { MeContext } from "../me";
import { DomainDetailPanel } from "./Domains";
import { Overview } from "./Overview";
import { ProjectDetail } from "./ProjectDetail";
import { Projects } from "./Projects";
import { Users } from "./Users";
import { Reports } from "./Reports";
import { ServerDetail } from "./ServerDetail";
import { ServerForm } from "./ServerForm";

const viewer: Me = {
  user: {
    id: "viewer", username: "viewer", name: "Viewer", email: "viewer@example.com", role: "office_admin",
    must_change_password: false, two_factor: false, receive_emails: false, avatar_version: 0,
  },
  next_step: null,
  permissions: ["secrets.view", "secrets.edit", "servers.edit", "projects.edit"],
  owner_projects: ["owned"],
  bo_projects: [],
};

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json([]));
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  function render(content: ReactNode, me = viewer, path: string | null = "/") {
    act(() => root.render(
      <QueryClientProvider client={client}>
        <MeContext value={me}>
          {path === null ? content : <MemoryRouter initialEntries={[path]}>{content}</MemoryRouter>}
        </MeContext>
      </QueryClientProvider>,
    ));
  }
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  });
  return { client, fetch, box, render };
}

test.each(["secrets", "history"])("restricted ?tab=%s lands on overview and keeps notes visible", (tab) => {
  const { client, box, render } = setup();
  const time = "2026-01-01T00:00:00Z";
  client.setQueryData(["servers", "s"], {
    server: {
      id: "s", name: "Server", role: "Web", project_id: "other", project_name: "Other", status: "active",
      created_at: time, reviewed_at: time, review_due: time, updated_at: time, environment: "production",
      access: "private instructions", note: "public notes",
    },
    ips: [], disks: [], running_services: [],
  });
  const me = tab === "history" ? { ...viewer, permissions: [] } : viewer;
  render(<Routes><Route path="/servers/:id" element={<ServerDetail />} /></Routes>, me, `/servers/s?tab=${tab}`);
  expect(box.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Overview");
  expect(box.textContent).toContain("public notes");
  expect(box.textContent).not.toContain("private instructions");
  expect(box.textContent).not.toContain("Credentials");
  expect(client.getQueryState(["secrets", "s"])).toBeUndefined();
  expect(client.getQueryState(["changes", "s"])).toBeUndefined();
});

test("domain title stays outside the scrolling body and monitoring precedes details", () => {
  const { box, render } = setup();
  const item = { id: "d", kind: "domain", provider: "", name: "sample.test", project_id: "owned", cost: null } as DomainRow;
  render(<DomainDetailPanel item={item} onClose={vi.fn()} onEdit={vi.fn()} />);
  const body = box.querySelector(".quick-panel__head + .quick-panel__body")!;
  expect(box.querySelector(".quick-panel__head h2")?.textContent).toContain(item.name);
  expect(box.querySelector('.quick-panel__head [aria-label="Copy"]')).not.toBeNull();
  expect(box.querySelector('.quick-panel__head [aria-label="Delete sample.test"]')).not.toBeNull();
  expect(body.querySelector('[aria-label="Delete sample.test"]')).toBeNull();
  expect(body.textContent).toMatch(/Monitoring.*Project.*Encrypted Cert Vault/);
  render(<DomainDetailPanel item={{ ...item, kind: "license" }} onClose={vi.fn()} onEdit={vi.fn()} />);
  expect(body.textContent).not.toContain("Monitoring");
});

test("domain files are only requested when the viewer has the project role", () => {
  const { box, fetch, render } = setup();
  const panel = (project_id: string | null) => {
    const item = { id: "d", kind: "ssl", name: "sample.test", project_id, cost: null, file_count: 2 } as DomainRow;
    return <DomainDetailPanel item={item} onClose={vi.fn()} onEdit={vi.fn()} />;
  };
  render(panel(null));
  expect(box.textContent).not.toContain("Encrypted Cert Vault");
  render(panel("other"));
  expect(box.textContent).not.toContain("Encrypted Cert Vault");
  expect(fetch).not.toHaveBeenCalled();
  render(panel("owned"));
  expect(box.textContent).toContain("Encrypted Cert Vault");
  expect(fetch).toHaveBeenCalledWith("/api/v1/domains/d/files", expect.anything());
});

test("history requires access to the current project and the snapshot project", () => {
  const { box, client, render } = setup();
  client.setQueryData(["servers"], [{ id: "s", project_id: "owned" }, { id: "moved", project_id: "other" }]);
  const entries = ["s", "moved"].map((id, index) => ({
    id: index, actor_id: null, actor_email: "admin@example.com", entity: "server", entity_id: id,
    action: "update", at: "2026-01-01T00:00:00Z",
    detail: {
      before: { name: id, project_id: "other", access: "previous instructions" },
      after: { name: id, project_id: "owned", access: `instructions for ${id}` },
    },
  }));
  render(<History entries={entries} />);
  expect(box.textContent).toContain("instructions for s");
  expect(box.textContent).not.toContain("previous instructions");
  expect(box.textContent).not.toContain("instructions for moved");
});

test("report previews respect each project and drop restricted templates when access is lost", () => {
  const { box, client, render } = setup();
  const columns = [{ field: "access", title: "Access instructions" }];
  const definition = { dataset: "servers", columns, filters: [], split_by: null };
  client.setQueryData(["report-fields", true], { servers: columns });
  client.setQueryData(["report-fields", false], { servers: columns });
  client.setQueryData(["report-templates"], [{ id: "t", name: "Saved access report", definition }]);
  client.setQueryData(["servers"], [
    { project_id: "owned", access: "visible instructions" },
    { project_id: "other", access: "hidden instructions" },
  ]);
  render(<Reports />);
  const saved = Array.from(box.querySelectorAll("button")).find((button) => button.textContent?.includes("Saved access report"));
  act(() => saved!.click());
  expect(box.textContent).toContain("visible instructions");
  expect(box.textContent).not.toContain("hidden instructions");
  render(<Reports />, { ...viewer, owner_projects: [] });
  expect(box.textContent).not.toContain("Saved access report");
  expect(box.textContent).not.toContain("visible instructions");
  expect(box.textContent).not.toContain("Access instructions");
});

test.each(["new", "edit"])("the %s server form checks the selected project for access instructions", (mode) => {
  const { client, box, render } = setup();
  client.setQueryData(["networks"], []);
  client.setQueryData(["projects"], [{ id: "owned", name: "Owned" }, { id: "other", name: "Other" }]);
  client.setQueryData(["servers", "s"], {
    server: {
      id: "s", name: "Web", vmid: "", project_id: "owned", status: "active", environment: "production",
      access: "original instructions", note: "", os: "",
    },
    ips: [], ports: [], depends_on: [],
  });
  const path = mode === "new" ? "/servers/new?project=owned" : "/servers/s/edit";
  render(
    <Routes>
      <Route path="/servers/new" element={<ServerForm />} />
      <Route path="/servers/:id/edit" element={<ServerForm />} />
    </Routes>,
    viewer, path,
  );
  const open = (label: string) => {
    const buttons = Array.from(box.querySelectorAll<HTMLButtonElement>("nav button"));
    act(() => buttons.find((el) => el.textContent?.includes(label))!.click());
  };
  open("Specs & Storage");
  expect(box.querySelector<HTMLTextAreaElement>('[name="access"]')?.value).toBe(mode === "new" ? "" : "original instructions");
  const switchProject = () => {
    open("General");
    const picker = box.querySelector<HTMLInputElement>('[name="project_id"]')!;
    act(() => { picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    act(() => document.querySelector<HTMLElement>('[role="option"][aria-selected="false"]')!.click());
    open("Specs & Storage");
    return picker.value;
  };
  expect(switchProject()).toBe("Other");
  expect(box.querySelector('[name="access"]')).toBeNull();
  expect(switchProject()).toBe("Owned");
  expect(box.querySelector<HTMLTextAreaElement>('[name="access"]')?.value).toBe(mode === "new" ? "" : "original instructions");
});

const members = ["owner", "infra_bo", "app_bo", "member"].map((role) => ({
  id: role, name: role, role, email: role + "@example.org",
}));

function membershipEditor(me: Me) {
  const { client, render, box, fetch } = setup();
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = showModal; });
  client.setQueryData(["projects"], [{ id: "owned", code: "P", name: "Project", links: [] }]);
  client.setQueryData(["members", "owned"], members);
  client.setQueryData(["directory"], [...members, { id: "new", name: "New", email: "new@example.org" }]);
  render(<Routes><Route path="/projects/:id" element={<ProjectDetail />} /></Routes>, me, "/projects/owned");
  const manage = Array.from(box.querySelectorAll("button")).find((button) => button.textContent === "Manage");
  act(() => manage!.click());
  const dialog = box.querySelector("dialog")!;
  const checks = Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  const openRoles = () => {
    act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="Role for member"]')!.click());
    return Array.from(dialog.querySelectorAll<HTMLElement>('[role="option"]'));
  };
  return { dialog, checks, openRoles, fetch };
}

test("projects.edit preserves locked Owners and BOs when adding and removing members", async () => {
  const { dialog, checks, openRoles, fetch } = membershipEditor({ ...viewer, permissions: ["projects.edit"], owner_projects: [] });
  expect(checks.map((check) => check.disabled)).toEqual([true, true, true, false, false]);
  expect(dialog.querySelectorAll('[role="combobox"]')).toHaveLength(1);
  const options = openRoles();
  expect(options.map((option) => option.textContent)).toEqual(["Member"]);
  act(() => options[0]!.click());
  act(() => checks[3]!.click());
  act(() => checks[4]!.click());
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  const put = fetch.mock.calls.find(([, init]) => init.method === "PUT");
  expect(put?.[0]).toBe("/api/v1/projects/owned/members");
  expect(JSON.parse(String(put?.[1].body))).toEqual({ members: [
    { user_id: "owner", role: "owner" },
    { user_id: "infra_bo", role: "infra_bo" },
    { user_id: "app_bo", role: "app_bo" },
    { user_id: "new", role: "member" },
  ] });
});

test.each(["owner", "project_admin"])("%s can manage both BO roles", (role) => {
  const admin = role === "project_admin";
  const { checks, openRoles, dialog } = membershipEditor(admin
    ? { ...viewer, user: { ...viewer.user, role: "project_admin" }, owner_projects: [] }
    : { ...viewer, permissions: [] });
  expect(checks.map((check) => check.disabled)).toEqual([!admin, false, false, false, false]);
  const options = openRoles();
  expect(options.map((option) => option.textContent)).toEqual([...(admin ? ["Owner"] : []), "Infra BO", "App BO", "Member"]);
  act(() => options.find((option) => option.textContent === "App BO")!.click());
  expect(dialog.querySelector('[aria-label="Role for member"]')?.textContent).toBe("App BO");
});

test("account editor uses profile membership roles to protect Owner and BO assignments", async () => {
  const { client, fetch, render, box } = setup();
  const projects = [...members.map(({ id, role }) => ({ id, name: id, member_role: role })),
    { id: "owned", name: "Owned", member_role: "infra_bo" }];
  client.setQueryData(["projects"], projects);
  client.setQueryData(["users"], [{
    ...viewer.user, id: "target", role: "user", active: true, last_login_at: null, project_ids: projects.map(({ id }) => id),
  }]);
  fetch.mockImplementation(async (url) => Response.json(url.includes("/profiles/") ? { projects } : []));
  const router = createMemoryRouter([{ path: "/", element: <Users /> }]);
  render(<RouterProvider router={router} />, viewer, null);
  act(() => box.querySelector<HTMLElement>("tbody tr")!.click());
  await act(async () => {
    Array.from(box.querySelectorAll<HTMLButtonElement>("aside button")).find((button) => button.textContent === "Edit")!.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(client.getQueryData(["profile", "viewer", "user/target", undefined, true])).toEqual({ projects }));
  });
  const checks = box.querySelectorAll<HTMLInputElement>("aside fieldset input");
  expect(Array.from(checks, (check) => check.disabled)).toEqual([true, true, true, false, false]);
});

test.each(["owner", "bo"])("a project-only %s can deep-link to server history and open Overview history", async (role) => {
  const { client, box, render, fetch } = setup();
  const me = { ...viewer, permissions: [], owner_projects: role === "owner" ? ["owned"] : [], bo_projects: role === "bo" ? ["owned"] : [] };
  const server = { id: "s", name: "Web", role: "Web", project_id: "owned", status: "active", environment: "production" };
  client.setQueryData(["servers", "s"], { server, ips: [], running_services: [] });
  render(<Routes><Route path="/servers/:id" element={<ServerDetail />} /></Routes>, me, "/servers/s?tab=history");
  expect(box.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("History");
  expect(box.textContent).toContain("Change history");
  expect(fetch).toHaveBeenCalledWith("/api/v1/changes?server_id=s", expect.anything());
  const entry = {
    id: 1, entity: "server", entity_id: "s", actor_email: "editor@example.org", action: "update",
    at: "2026-01-01T00:00:00Z", detail: { before: { name: "Old" }, after: { name: "Web" } },
  };
  fetch.mockImplementation(async (url) => Response.json(url.endsWith("/changes") ? [entry] : []));
  render(<Overview />, me);
  expect(fetch).not.toHaveBeenCalledWith("/api/v1/changes", expect.anything());
  const changeTab = () => Array.from(box.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) => el.textContent?.includes("Change history"));
  act(() => changeTab()!.click());
  expect(fetch).toHaveBeenCalledWith("/api/v1/changes", expect.anything());
  await act(async () => { await vi.waitFor(() => expect(client.getQueryData(["changes"])).toEqual([entry])); });
  expect(changeTab()!.textContent).toBe("Change history1");
  expect(box.textContent).toContain("editor");
  act(() => box.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
  fetch.mockImplementation(async (url) => Response.json(url.endsWith("/changes") ? [entry, { ...entry, id: 2 }] : []));
  await act(async () => { await client.invalidateQueries({ queryKey: ["changes"] }); });
  await act(async () => { await vi.waitFor(() => expect(changeTab()!.textContent).toBe("Change history2")); });
  render(<Overview />, { ...me, owner_projects: [], bo_projects: [] });
  expect(changeTab()).toBeUndefined();
  expect(box.textContent).not.toContain("editor");
});

test.each(["success", "retry", "empty"])("a mid-edit credential grant refreshes access before saving and preserves other edits (%s)", async (outcome) => {
  const { client, box, render, fetch } = setup();
  const detail = {
    server: {
      id: "s", name: "Web", version: 1, project_id: "owned", vmid: "", role_id: "r", source_id: "source",
      status: "active", environment: "production", access: "", note: "", os: "",
    },
    ips: [{ address: "10.0.0.1", network_id: "n" }], ports: [], depends_on: [],
  };
  client.setQueryData(["servers", "s"], detail);
  const form = <Routes>
    <Route path="/servers/:id/edit" element={<ServerForm />} />
    <Route path="/servers/:id" element={<div>Saved</div>} />
  </Routes>;
  render(form, { ...viewer, owner_projects: [] }, "/servers/s/edit");
  const name = box.querySelector<HTMLInputElement>('[name="name"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Edited");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => Array.from(box.querySelectorAll<HTMLButtonElement>("nav button")).find((el) => el.textContent?.includes("Specs & Storage"))!.click());
  const access = () => box.querySelector<HTMLTextAreaElement>('[name="access"]');
  const save = () => box.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(access()).toBeNull();
  let resolve!: (result: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const instructions = outcome === "empty" ? "" : "Use VPN";
  const authorized = { ...detail, server: { ...detail.server, access: instructions } };
  fetch.mockImplementation(async (url, init) => {
    if (url !== "/api/v1/servers/s") return Response.json([]);
    return init.method === "GET" ? pending : Response.json(authorized);
  });
  render(form, viewer);
  expect(fetch).toHaveBeenCalledWith("/api/v1/servers/s", expect.objectContaining({ method: "GET" }));
  expect(access()?.disabled).toBe(true);
  expect(save().disabled).toBe(true);
  act(() => box.querySelector("form")!.requestSubmit());
  expect(fetch.mock.calls.some(([, init]) => init.method === "PATCH")).toBe(false);
  if (outcome === "retry") {
    await act(async () => resolve(Response.json({ message: "Unavailable" }, { status: 503 })));
    expect(save().disabled).toBe(true);
    expect(access()?.disabled).toBe(true);
    fetch.mockImplementation(async (url) => Response.json(url === "/api/v1/servers/s" ? authorized : []));
    const retry = Array.from(box.querySelectorAll("button")).find((button) => button.textContent === "Retry loading access instructions");
    await act(async () => retry!.click());
  } else {
    await act(async () => resolve(Response.json(authorized)));
  }
  expect(access()?.value).toBe(instructions);
  expect(save().disabled).toBe(false);
  await act(async () => save().click());
  const patch = fetch.mock.calls.find(([, init]) => init.method === "PATCH");
  expect(JSON.parse(String(patch?.[1].body))).toMatchObject({ name: "Edited", access: instructions, version: 1 });
});

test("restricted server edit omits access from PATCH payload so server-side role upgrades cannot wipe it", async () => {
  const { client, box, render, fetch } = setup();
  const detail = {
    server: {
      id: "s", name: "Web", version: 1, project_id: "owned", vmid: "", role_id: "r", source_id: "source",
      status: "active", environment: "production", access: "", note: "", os: "",
    },
    ips: [{ address: "10.0.0.1", network_id: "n" }], ports: [], depends_on: [],
  };
  client.setQueryData(["servers", "s"], detail);
  fetch.mockImplementation(async (url) => {
    if (url === "/api/v1/servers/s") return Response.json(detail);
    return Response.json([]);
  });
  render(
    <Routes>
      <Route path="/servers/:id/edit" element={<ServerForm />} />
      <Route path="/servers/:id" element={<div>Saved</div>} />
    </Routes>,
    { ...viewer, owner_projects: [] },
    "/servers/s/edit",
  );
  await act(async () => box.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  const patch = fetch.mock.calls.find(([, init]) => init.method === "PATCH");
  const payload = JSON.parse(String(patch?.[1].body)) as Record<string, unknown>;
  expect(payload).not.toHaveProperty("access");
});

test("ServerForm blocks dirty navigation and releases it after saving", async () => {
  const { client, fetch, render, box } = setup();
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  const detail = {
    server: {
      id: "s", name: "Web", version: 1, project_id: "owned", vmid: "", role_id: "r", source_id: "source",
      status: "active", environment: "production", access: "VPN", note: "", os: "",
    },
    ips: [{ address: "10.0.0.1", network_id: "n" }], ports: [], depends_on: [],
  };
  client.setQueryData(["servers", "s"], detail);
  fetch.mockImplementation(async (url) => Response.json(url === "/api/v1/servers/s" ? detail : []));
  const router = createMemoryRouter([
    { path: "/servers/:id/edit", element: <ServerForm /> },
    { path: "/servers/:id", element: <p>Saved</p> },
    { path: "/projects", element: <p>Projects</p> },
  ], { initialEntries: ["/servers/s/edit"] });
  render(<RouterProvider router={router} />, viewer, null);
  const name = box.querySelector<HTMLInputElement>('[name="name"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Changed");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await router.navigate("/projects"); });
  expect(router.state.location.pathname).toBe("/servers/s/edit");
  act(() => Array.from(box.querySelectorAll<HTMLButtonElement>("dialog button")).find((el) => el.textContent === "Stay")!.click());
  expect(name.value).toBe("Changed");
  await act(async () => box.querySelector("form")!.requestSubmit());
  expect(router.state.location.pathname).toBe("/servers/s");
  expect(box.querySelector("dialog")).toBeNull();
});

function tableSetup() {
  const setupResult = setup();
  const { box } = setupResult;
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  const type = async (selector: string, text: string) => {
    const field = box.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const click = async (name: string) => {
    const button = Array.from(box.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === name || b.textContent === name);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  return { ...setupResult, type, click };
}

test("accounts show who receives alerts, switch it in place, and confirm beside the chosen action", async () => {
  const { client, fetch, render, box, click } = tableSetup();
  const person = { ...viewer.user, role: "user", active: true, last_login_at: "2026-01-01T00:00:00Z", project_ids: [], version: 3 };
  const users = [
    { ...person, id: "on", name: "On", two_factor: true, receive_emails: true },
    { ...person, id: "off", name: "Off", two_factor: false, receive_emails: false },
  ];
  client.setQueryData(["users"], users);
  fetch.mockImplementation(async (url) => Response.json(url === "/api/v1/users" ? users : []));
  const router = createMemoryRouter([{ path: "/", element: <Users /> }]);
  render(<RouterProvider router={router} />, viewer, null);
  const rows = [...box.querySelectorAll<HTMLElement>("tbody tr")];
  expect(rows.map((row) => row.querySelector('[role="switch"]')!.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  await act(async () => rows[0]!.querySelector<HTMLElement>('[role="switch"][aria-checked="true"]')!.click());
  const muted = fetch.mock.calls.find(([url, options]) => url === "/api/v1/users/on" && options.method === "PATCH")!;
  expect(JSON.parse(muted[1].body as string)).toMatchObject({ receive_emails: false, active: true, version: 3 });
  expect(box.querySelector("aside section")).toBeNull();
  const labels = () => [...box.querySelectorAll("aside section")].map((group) => [...group.querySelectorAll("button")].map((el) => el.textContent));
  await act(async () => rows[1]!.click());
  expect(labels()).toEqual([["Reset password"], ["Lock", "Delete"]]);
  await click("Turn on email alerts");
  const [, init] = fetch.mock.calls.find(([url, options]) => url === "/api/v1/users/off" && options.method === "PATCH")!;
  expect(JSON.parse(init.body as string)).toMatchObject({ receive_emails: true, active: true, version: 3 });

  await act(async () => box.querySelector<HTMLElement>("tbody tr")!.click());
  expect(labels()).toEqual([["Reset password", "Reset 2FA"], ["Lock", "Delete"]]);
  await click("Reset 2FA");
  const groups = () => [...box.querySelectorAll("aside section")].map((group) => group.querySelector('[role="alertdialog"]')?.textContent);
  expect(groups()[0]).toContain("scan a new QR code");
  await click("Delete");
  expect(groups()[0]).toBeUndefined();
  expect(groups()[1]).toContain("Permanently delete");
  expect(fetch.mock.calls.some(([, options]) => options.method === "DELETE" || options.method === "POST")).toBe(false);
});

test("account filters replace history, keep foreign keys and preserve a dirty editor until real navigation", async () => {
  const { client, render, box, type, click } = tableSetup();
  client.setQueryData(["users"], [{
    ...viewer.user, id: "target", role: "user", active: true, last_login_at: null, project_ids: [],
  }]);
  const router = createMemoryRouter([{ path: "/", element: <Users /> }, { path: "/away", element: null }], {
    initialEntries: ["/away", "/?tab=outer&id=42&users.role=bad&users.sort=name.sideways&users.page=2&users.size=-1&users.no2fa=bad"],
  });
  render(<RouterProvider router={router} />, viewer, null);
  expect(box.querySelector('[aria-sort="ascending"]')).toBeNull();
  await act(async () => box.querySelector<HTMLElement>("tbody tr")!.click());
  await click("Edit");
  await type("#acc-name", "Draft");
  await type('[type="search"]', "No match");
  expect(router.state.location.search).toBe("?tab=outer&id=42&users.q=No+match");
  expect(box.querySelector("dialog")).toBeNull();
  expect(box.querySelector<HTMLInputElement>("#acc-name")?.value).toBe("Draft");
  await act(async () => { await router.navigate(-1); });
  expect(box.querySelector("dialog")?.textContent).toContain("Unsaved changes");
  await click("Stay");
  expect(box.querySelector<HTMLInputElement>("#acc-name")?.value).toBe("Draft");
  await click("Permissions");
  await click("Discard");
  expect(router.state.location.search).toContain("users.tab=groups");
  await act(async () => { await router.navigate(-1); });
  expect(box.querySelector<HTMLInputElement>('[type="search"]')?.value).toBe("No match");
});

test("grouped project columns, density and saved filters survive a remount and are private to each user", async () => {
  const { client, render, box, type, click } = tableSetup();
  const key = "infraplot-table-v1-projects-viewer";
  localStorage.setItem(key, "{broken");
  onTestFinished(() => localStorage.removeItem(key));
  client.setQueryData(["projects"], [{ id: "a", name: "Alpha", code: "A", category: "Team", servers: 0, domains: 0, maps: 0, archived: false, updated_at: "2026-01-01" }]);
  const path = "/?projects.q=Alpha&projects.sort=code.desc&tab=outer";
  render(<Projects />, viewer, path);
  const code = () => box.querySelector(".project-tree-row--child .project-tree-code")?.textContent;
  const sort = () => box.querySelector('[aria-label="Sort projects"]')?.textContent;
  expect(code()).toBe("A");
  expect(sort()).toBe("Code ↓");
  await click("Table options");
  await act(async () => box.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click());
  expect(code()).toBeUndefined();
  await click("Compact");
  await type('[aria-label="Filter name"]', "Alpha team");
  await click("Save filters");
  await type('[aria-label="Filter name"]', " alpha TEAM ");
  expect(box.querySelector('[role="alert"]')?.textContent).toContain("already exists");
  await click("Rename Alpha team");
  await type('[aria-label="Filter name"]', "Team A");
  await click("Save name");
  await click("Close");
  render(null);
  render(<Projects />, { ...viewer, user: { ...viewer.user, id: "other" } });
  expect(code()).toBe("A");
  expect(box.querySelector(".project-tree.dense-rows")).toBeNull();
  await click("Table options");
  expect(box.querySelector("dialog")?.textContent).not.toContain("Team A");
  render(null);
  render(<Projects />);
  expect(code()).toBeUndefined();
  expect(box.querySelector(".project-tree.dense-rows")).toBeTruthy();
  await click("Table options");
  await click("Reset to default");
  await click("Team A");
  expect(code()).toBe("A");
  expect(box.querySelector<HTMLInputElement>('[type="search"]')?.value).toBe("Alpha");
  expect(sort()).toBe("Code ↓");
  await click("Table options");
  await click("Delete Team A");
  expect(box.querySelector("dialog")?.textContent).not.toContain("Team A");
});

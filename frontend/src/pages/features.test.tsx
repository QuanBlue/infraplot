import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import type { DomainRow, Me, ProjectRow, ProjectSecurityGroup, ServerDetail as ServerDetailData, TrashedProjectRow } from "../api/types";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { Domains } from "./Domains";
import { Projects } from "./Projects";
import { ServerDetail } from "./ServerDetail";
import { System } from "./System";

const adminMe: Me = {
  user: {
    id: "admin-1",
    username: "admin",
    email: "admin@example.org",
    name: "Super Admin",
    role: "superadmin",
    must_change_password: false,
    two_factor: true,
    receive_emails: true,
    avatar_version: 0,
  },
  next_step: null,
  permissions: [
    "projects.view",
    "projects.edit",
    "servers.edit",
    "maps.edit",
    "networks.view",
    "networks.edit",
    "assets.view",
    "assets.edit",
    "vulnerabilities.view",
    "vulnerabilities.edit",
    "reports.edit",
    "secrets.view",
    "secrets.edit",
  ],
  owner_projects: [],
  bo_projects: [],
};

const ownerMe: Me = {
  ...adminMe,
  user: { ...adminMe.user, id: "owner-1", username: "owner", email: "owner@example.org", name: "Owner", role: "user" },
  permissions: [],
  owner_projects: ["p1"],
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.unstubAllGlobals();
});

function mount(me: Me, initialUrl = "/") {
  setLang("en");
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  cleanups.push(() => {
    act(() => root.unmount());
    client.clear();
    box.remove();
    HTMLDialogElement.prototype.showModal = originalShowModal;
  });
  const render = (node: React.ReactNode, currentMe = me) =>
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <MeContext.Provider value={currentMe}>
            <MemoryRouter initialEntries={[initialUrl]}>{node}</MemoryRouter>
          </MeContext.Provider>
        </QueryClientProvider>,
      ),
    );
  return { client, box, fetch, render };
}

test("Domains table omits the Cert column while keeping domain rows clickable", () => {
  const { client, box, render } = mount(adminMe, "/domains");
  const rows: DomainRow[] = [
    {
      id: "d1",
      kind: "domain",
      name: "app.example.com",
      project_id: "p1",
      project: "P1",
      project_name: "Project 1",
      server_id: null,
      server: null,
      record_type: "A",
      proxied: true,
      zero_trust: false,
      protocol: "https",
      port: null,
      path: "",
      target: "10.0.0.1",
      provider: "Cloudflare",
      expires_on: null,
      auto_renew: false,
      cost: null,
      currency: "VND",
      note: "Main app",
      file_count: 2,
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ];
  client.setQueryData(["domains"], rows);
  client.setQueryData(["projects"], []);
  render(<Domains />);
  const headers = Array.from(box.querySelectorAll("thead th")).map((th) => th.textContent?.trim());
  expect(headers).not.toContain("Cert");
  expect(headers).toContain("Domain");
  expect(box.textContent).toContain("app.example.com");
});

test("ServerDetail OpenPorts aggregates both inbound and outbound rules from all attached Security Groups", () => {
  const { client, box, render } = mount(adminMe, "/servers/s1?tab=network");
  const detail = {
    server: {
      id: "s1",
      name: "doris-01",
      vmid: "101",
      source_id: "src1",
      source: "Cloud",
      project_id: "p1",
      project: "P1",
      project_name: "Project 1",
      owner_id: null,
      owner: "",
      bo_id: null,
      bo: "",
      role_id: "r1",
      role: "Database",
      location_id: null,
      location: null,
      environment: "production",
      status: "active",
      primary_ip: "10.0.6.10",
      ips: "10.0.6.10",
      ports: "",
      os: "Ubuntu",
      services: "",
      cpu: 8,
      ram_gb: 32,
      disk_gb: 500,
      bandwidth: "",
      bandwidth_mbps: null,
      zone: "",
      gpu: null,
      gpu_ram_gb: null,
      vip_ip: "",
      elastic_ip: "",
      elastic_ip_id: "",
      vpc_id: null,
      vpc_name: null,
      security_group_ids: ["sg1", "sg2"],
      server_group_id: null,
      server_group_name: null,
      server_group_icon: null,
      access: "",
      note: "",
      reviewed_at: "2026-01-01T00:00:00Z",
      review_months: 6,
      review_due: "2026-07-01T00:00:00Z",
      created_at: "2026-01-01T00:00:00Z",
      version: 1,
      updated_at: "2026-01-01T00:00:00Z",
    },
    ips: [],
    ports: [],
    disks: [],
    running_services: [],
    depends_on: [],
    used_by: [],
  } as ServerDetailData;
  const sgs: ProjectSecurityGroup[] = [
    {
      id: "sg1",
      project_id: "p1",
      name: "SG_AllServer",
      sg_id: "",
      vpc_name: "",
      description: "",
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      rules: [
        { rule_id: "r1", direction: "inbound", protocol: "tcp", port: "9000-9200", cidr_or_sg: "10.129.0.128/26", note: "PROM" },
        { rule_id: "r2", direction: "outbound", protocol: "tcp", port: "443", cidr_or_sg: "0.0.0.0/0", note: "HTTPS egress" },
      ],
    },
    {
      id: "sg2",
      project_id: "p1",
      name: "SG_Doris",
      sg_id: "",
      vpc_name: "",
      description: "",
      version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      rules: [
        { rule_id: "r3", direction: "inbound", protocol: "tcp", port: "9030", cidr_or_sg: "10.0.6.0/24", note: "Query Doris" },
        { rule_id: "r4", direction: "outbound", protocol: "udp", port: "53", cidr_or_sg: "10.0.0.2/32", note: "DNS" },
      ],
    },
  ];
  client.setQueryData(["servers", "s1"], detail);
  client.setQueryData(["servers"], []);
  client.setQueryData(["projects"], []);
  client.setQueryData(["issues"], []);
  client.setQueryData(["networks"], []);
  client.setQueryData(["prefixes"], []);
  client.setQueryData(["project-subnets", "p1"], []);
  client.setQueryData(["project-sgs", "p1"], sgs);

  render(
    <Routes>
      <Route path="/servers/:id" element={<ServerDetail />} />
    </Routes>,
  );

  expect(box.textContent).toContain("All (4)");
  expect(box.textContent).toContain("Inbound (2)");
  expect(box.textContent).toContain("Outbound (2)");
  expect(box.textContent).toContain("HTTPS egress");
  expect(box.textContent).toContain("DNS");
  expect(box.textContent).toContain("Query Doris");

  const outboundBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent === "Outbound (2)")!;
  act(() => outboundBtn.click());
  expect(box.textContent).toContain("HTTPS egress");
  expect(box.textContent).toContain("DNS");
  expect(box.textContent).not.toContain("Query Doris");
});

test("Projects Trash view lists deleted projects, restores them, and restricts permanent purge to admins", async () => {
  const { client, box, fetch, render } = mount(ownerMe, "/projects?view=trash");
  const trashed: TrashedProjectRow[] = [
    {
      id: "p-trash",
      code: "OLD",
      name: "Deleted Project",
      category: "",
      summary: "Removed by mistake",
      description: "",
      icon_name: null,
      icon_color: null,
      icon_data: null,
      links: [],
      archived: false,
      owner_id: null,
      bo_id: null,
      pm_id: null,
      app_bo_id: null,
      deploy_dev_id: null,
      project_dev_id: null,
      owner: null,
      bo: null,
      pm: null,
      app_bo: null,
      deploy_dev: null,
      project_dev: null,
      servers: 3,
      domains: 1,
      maps: 2,
      deleted_at: new Date().toISOString(),
      purge_at: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000).toISOString(),
      deleted_by: "owner-1",
      deleted_by_name: "Owner",
      deleted_by_email: "owner@example.org",
      version: 2,
      updated_at: new Date().toISOString(),
    },
  ];
  client.setQueryData(["projects"], [] as ProjectRow[]);
  client.setQueryData(["projects/trash"], trashed);
  fetch.mockImplementation(async (url, init) => {
    if (url === "/api/v1/projects/p-trash/restore" && init?.method === "POST") {
      return Response.json({ id: "p-trash", code: "OLD", name: "Deleted Project" });
    }
    return Response.json([]);
  });

  render(<Projects />, ownerMe);
  expect(box.textContent).toContain("Deleted Project");
  expect(box.textContent).toContain("30 days");
  expect(box.textContent).toContain("Restore");
  expect(box.textContent).not.toContain("Purge");

  // Super Admin sees Purge as well.
  render(<Projects />, adminMe);
  expect(box.textContent).toContain("Purge");

  const restoreBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.includes("Restore"))!;
  await act(async () => restoreBtn.click());
  expect(fetch).toHaveBeenCalledWith("/api/v1/projects/p-trash/restore", expect.objectContaining({ method: "POST" }));
});

test("Audit log widens Action, Actor, and Entity columns and avoids ellipsis clipping on badges", () => {
  const { client, box, render } = mount(adminMe, "/system");
  client.setQueryData(["audit", ""], {
    pages: [
      {
        entries: [
          {
            id: 1,
            at: "2026-12-30T08:50:24Z",
            actor_id: "u1",
            actor_email: "quannt39@example.org",
            action: "verify_two_factor",
            entity: "user",
            entity_id: "u1",
            detail: {},
          },
          {
            id: 2,
            at: "2026-12-29T16:18:32Z",
            actor_id: "u1",
            actor_email: "quannt39@example.org",
            action: "export",
            entity: "report",
            entity_id: "r1",
            detail: {},
          },
          {
            id: 3,
            at: "2026-12-29T16:03:05Z",
            actor_id: "u1",
            actor_email: "quannt39@example.org",
            action: "reject",
            entity: "account_request",
            entity_id: "req1",
            detail: {},
          },
        ],
        next: null,
      },
    ],
    pageParams: [0],
  });

  render(<System />);
  const actionHeader = Array.from(box.querySelectorAll("thead th")).find((th) => th.textContent?.trim() === "Action")!;
  const actorHeader = Array.from(box.querySelectorAll("thead th")).find((th) => th.textContent?.trim() === "Actor")!;
  const entityHeader = Array.from(box.querySelectorAll("thead th")).find((th) => th.textContent?.trim() === "Entity")!;
  expect(actionHeader.className).toContain("w-[196px]");
  expect(actorHeader.className).toContain("w-[210px]");
  expect(entityHeader.className).toContain("w-[168px]");
  expect(box.textContent).toContain("Verified 2FA code");
  expect(box.textContent).toContain("Exported a report");
  expect(box.textContent).toContain("Account request");
  expect(box.textContent).toContain("Report");
});

test("Audit sends filters, continues a partial search, and clears all filters", async () => {
  const { box, fetch, render } = mount(adminMe, "/system");
  fetch.mockImplementation(async (url) => {
    const params = new URL(url, "https://example.org").searchParams;
    const limited = params.has("q") && !params.has("before");
    return Response.json({
      entries: [], next: limited ? 42 : null, scan_limited: limited,
      scanned_through: limited ? "2026-03-07T12:30:00Z" : null,
    });
  });
  const latest = () => new URL(fetch.mock.calls.at(-1)![0], "https://example.org").searchParams;
  const input = (element: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const select = (label: string, option: string) => {
    act(() => box.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    act(() => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
      .find((item) => item.textContent === option)!.click());
  };
  const click = (label: string) => act(() => Array.from(box.querySelectorAll("button"))
    .find((item) => item.textContent === label)!.click());
  render(<System />);
  select("All actions", "Signed in");
  select("All entities", "Server");
  const dates = box.querySelectorAll<HTMLInputElement>('input[type="date"]');
  const from = dates.item(0);
  const to = dates.item(1);
  input(from, "2026-03-07");
  input(to, "2026-03-08");
  const search = box.querySelector<HTMLInputElement>('input[type="search"]')!;
  input(search, "Signed in");
  expect(latest().has("q")).toBe(false);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 360)); });
  expect(Object.fromEntries(latest())).toMatchObject({
    action: "login", entity: "server", q: "Signed in", q_actions: expect.stringContaining('"login":"signed in"'),
    from: new Date("2026-03-07T00:00").toISOString(),
    to: new Date("2026-03-09T00:00").toISOString(),
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(box.textContent).toContain("Older entries");
  expect(box.textContent).toContain("Searched back to");
  expect(box.querySelector("time")?.dateTime).toBe("2026-03-07T12:30:00Z");
  expect(box.textContent).not.toContain("No matching audit entries");
  click("Continue searching");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(latest().get("before")).toBe("42");
  expect(box.textContent).not.toContain("Searched back to");
  expect(box.textContent).toContain("No matching audit entries");
  click("Clear filters");
  expect(latest().size).toBe(0);
  expect([search.value, from.value, to.value]).toEqual(["", "", ""]);
});

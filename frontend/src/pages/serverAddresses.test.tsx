import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import type { Me } from "../api/types";
import { setLang } from "../lib/i18n";
import { MeContext } from "../me";
import { ServerDetail } from "./ServerDetail";
import { Servers } from "./Servers";

const server = {
  id: "s1", name: "GPU-A30", project_id: "p1", project_name: "Project", role: "GPU",
  status: "active", environment: "prod", services: "", bandwidth: "", security_group_ids: [],
  primary_ip: "10.0.6.68", ips: "10.129.1.121, 10.0.6.68, 10.0.0.3",
  vip_ip: "10.0.0.3", elastic_ip: "10.0.0.4, 10.0.0.5",
};

afterEach(() => vi.unstubAllGlobals());

function mount(node: React.ReactNode) {
  setLang("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", async () => Response.json([]));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const key of ["issues", "projects", "networks", "prefixes"]) client.setQueryData([key], []);
  client.setQueryData(["project-server-groups", "p1"], []);
  const empty = { ...server, id: "empty", name: "Empty", primary_ip: null, ips: "", vip_ip: "", elastic_ip: "" };
  client.setQueryData(["servers"], [server, empty, { ...empty, id: "one", name: "One", primary_ip: "10.0.0.6" }]);
  client.setQueryData(["servers", "s1"], {
    server, ips: [{ address: "2001:db8::1", is_primary: false }],
    ports: [], disks: [], running_services: [], depends_on: [], used_by: [],
  });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const me = { user: { role: "user" }, permissions: [], owner_projects: [], bo_projects: [] } as unknown as Me;
  act(() => root.render(
    <QueryClientProvider client={client}>
      <MeContext.Provider value={me}>
        <MemoryRouter initialEntries={["/servers/s1"]}>{node}</MemoryRouter>
      </MeContext.Provider>
    </QueryClientProvider>,
  ));
  return { box, cleanup() { act(() => root.unmount()); client.clear(); box.remove(); } };
}

test("header has one copy button per address, primary first", ({ onTestFinished }) => {
  const { box, cleanup } = mount(<Routes><Route path="/servers/:id" element={<ServerDetail />} /></Routes>);
  onTestFinished(cleanup);
  const header = box.querySelector("h1")!.parentElement!.nextElementSibling!;
  expect([...header.querySelectorAll("button")].map((button) => button.title)).toEqual(
    ["10.0.6.68", "10.129.1.121", "10.0.0.3", "2001:db8::1", "10.0.0.4", "10.0.0.5"].map((ip) => "Copy " + ip),
  );
  expect(header.textContent).toContain("Primary IP");
});

for (const projectId of [undefined, "p1"]) {
  test(`${projectId ? "grouped" : "flat"} list shows unique labelled addresses and expands without selecting`, ({ onTestFinished }) => {
    const { box, cleanup } = mount(<Servers projectId={projectId} />);
    onTestFinished(cleanup);
    const cell = (name: string) => [...box.querySelectorAll("tbody th")].find((th) => th.textContent?.includes(name))!.nextElementSibling!;
    expect(cell("Empty").textContent).toBe("—");
    expect(cell("One").textContent).toBe("10.0.0.6");
    const ips = cell(server.name);
    expect(ips.textContent).toBe("10.0.6.6810.129.1.121VIP10.0.0.3Elastic IP10.0.0.4+1");
    const button = ips.querySelector("button")!;
    button.focus();
    // jsdom needs the native button's keyboard-generated click dispatched explicitly.
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(ips.textContent).toContain("Elastic IP10.0.0.5");
    expect(ips.closest("tr")!.classList.contains("is-selected")).toBe(false);
  });
}

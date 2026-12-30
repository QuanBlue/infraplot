import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Me } from "../api/types";
import { MeContext } from "../me";
import { useHomePath } from "./Shell";

function home(permissions: string[], projects?: unknown[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  if (projects) client.setQueryData(["projects"], projects);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => { act(() => root.unmount()); client.clear(); vi.unstubAllGlobals(); });
  let path: string | null = null;
  const Probe = () => { path = useHomePath(); return null; };
  const me = { user: { role: "user" }, permissions, owner_projects: [], bo_projects: [] } as unknown as Me;
  act(() => root.render(<QueryClientProvider client={client}><MeContext value={me}><Probe /></MeContext></QueryClientProvider>));
  return path;
}

test("a project member lands on the overview, not on whatever the menu shows before projects load", () => {
  expect(home([])).toBeNull();
  expect(home([], [{ id: "p1" }])).toBe("/overview");
  expect(home(["projects.view"])).toBe("/overview");
  expect(home([], [])).toBe("/my-assets");
});

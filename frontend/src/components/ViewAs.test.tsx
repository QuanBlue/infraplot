import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Me } from "../api/types";
import { MeContext } from "../me";
import { ViewAsBanner, ViewAsDialog } from "./ViewAs";

const boss = { id: "boss", name: "Boss", username: "boss", email: "boss@example.com", role: "superadmin", active: true };
const an = { id: "an", name: "An", username: "an", email: "an@example.com", role: "user", active: true };
const locked = { ...an, id: "locked", name: "Locked", active: false };

function mount(node: ReactNode, me: object) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  const calls = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", calls);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["users"], [boss, an, locked]);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  onTestFinished(() => { act(() => root.unmount()); box.remove(); client.clear(); vi.unstubAllGlobals(); });
  const value = { permissions: [], owner_projects: [], bo_projects: [], ...me } as unknown as Me;
  act(() => root.render(<MemoryRouter><QueryClientProvider client={client}><MeContext value={value}>{node}</MeContext></QueryClientProvider></MemoryRouter>));
  return { box, calls, assign };
}

test("the dialog offers other active accounts and reloads as the chosen one", async () => {
  const { calls, assign } = mount(<ViewAsDialog onClose={() => {}} />, { user: boss });
  const rows = [...document.querySelectorAll<HTMLButtonElement>(".view-as-list button")];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.textContent).toContain("an@example.com");
  await act(async () => rows[0]!.click());
  expect(calls.mock.calls[0]![0]).toBe("/api/v1/auth/view-as");
  expect(calls.mock.calls[0]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ user_id: "an" }) });
  expect(assign).toHaveBeenCalledWith("/");
});

test("the banner only shows during a view and ends it", async () => {
  expect(mount(<ViewAsBanner />, { user: boss }).box.textContent).toBe("");
  const { box, calls, assign } = mount(<ViewAsBanner />, { user: an, viewer: boss });
  expect(box.textContent).toContain("An");
  await act(async () => box.querySelector("button")!.click());
  expect(calls.mock.calls[0]![1]).toMatchObject({ method: "DELETE" });
  expect(assign).toHaveBeenCalledWith("/");
});

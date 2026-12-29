import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import type { Me, Profile } from "../api/types";
import { MeContext } from "../me";
import { ProfileHover } from "./ProfileCard";

test("hover waits, survives crossing the gap and opens scoped detail without selecting the row", async () => {
  vi.useFakeTimers();
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const client = new QueryClient();
  const select = vi.fn();
  const profile: Profile = {
    user_id: "an",
    contact_id: "contact",
    contact_kind: "person",
    name: "An",
    username: "an",
    role: "user",
    project_role: "member",
    active: true,
    avatar_version: 0,
    contact_avatar_version: 0,
    email: "an@example.com",
    phone: "123",
    employee_code: "NV-003",
    department: "IT",
    can_view_assets: false,
    projects: [],
    servers: [],
    assets: [],
  };
  const fetchProfile = vi.fn(async () => Response.json(profile));
  vi.stubGlobal("fetch", fetchProfile);
  const me = { user: { id: "viewer" }, permissions: [], owner_projects: [], bo_projects: [] } as unknown as Me;
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  try {
    act(() =>
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <MeContext.Provider value={me}>
              <div onClick={select}>
                <ProfileHover contactId="contact" projectId="p" name="An" />
              </div>
            </MeContext.Provider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    );
    const trigger = box.querySelector(".person-trigger")!;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await advance(199);
    expect(fetchProfile).not.toHaveBeenCalled();
    await advance(1);
    await advance(5);
    expect(fetchProfile).toHaveBeenCalledWith("/api/v1/profiles/contact/contact?project_id=p", expect.anything());
    const card = document.querySelector(".person-popover")!;
    expect(box.contains(card)).toBe(false);
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    await advance(150);
    act(() => {
      card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await advance(200);
    expect(document.querySelector(".person-popover a")?.getAttribute("href")).toBe("mailto:an@example.com");
    expect(card.querySelectorAll("footer button")).toHaveLength(1);
    expect(card.querySelector("dd a + button")).toBeTruthy();
    act(() => card.querySelector<HTMLButtonElement>("footer button:last-child")!.click());
    await advance(5);
    expect(fetchProfile).toHaveBeenCalledWith("/api/v1/profiles/contact/contact?project_id=p&include_related=true", expect.anything());
    expect(select).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")?.textContent).toContain("@an");
    expect(document.querySelectorAll("dialog [role=tab]")).toHaveLength(2);
    expect(document.querySelectorAll("dialog dd button")).toHaveLength(6);
    const servers = document.querySelectorAll<HTMLButtonElement>("dialog [role=tab]")[1]!;
    act(() => servers.click());
    expect(servers.getAttribute("aria-selected")).toBe("true");
  } finally {
    act(() => root.unmount());
    box.remove();
    client.clear();
    vi.useRealTimers();
    HTMLDialogElement.prototype.showModal = originalShowModal;
    vi.unstubAllGlobals();
  }
});

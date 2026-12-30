import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { type ReactNode, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { api } from "../api/client";
import { setLang } from "../lib/i18n";
import { Toaster } from "./toast";
import { Dialog } from "./ui";
import { UNDO_MS, useKept, useUndoDelete } from "./undoDelete";

type Rule = { id: string; name: string; tags?: { id: string }[] };

let run = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLang("en");
  run++;
});
afterEach(async () => {
  // Messages and waiting deletes live outside React, so let them run out.
  await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A server with a few rules. `refuse` makes the next deletes fail. */
function open(extra?: ReactNode) {
  const [a, b] = [`a${run}`, `b${run}`];
  let rules: Rule[] = [{ id: a, name: "Alpha", tags: [{ id: b }] }, { id: b, name: "Beta" }];
  const calls: string[] = [];
  const state = { refuse: null as (() => Response) | null, inits: [] as RequestInit[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method !== "GET") calls.push(`${method} ${url.replace("/api/v1", "")}`);
    if (method === "DELETE") {
      state.inits.push(init);
      if (state.refuse) return state.refuse();
      rules = rules.filter((rule) => !url.includes(rule.id));
      return new Response(null, { status: 204 });
    }
    return Response.json(rules);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function List() {
    const remove = useUndoDelete();
    const list = useKept(useQuery({ queryKey: ["rules"], queryFn: () => api<Rule[]>("GET", "/rules") }));
    return list.data?.map((rule) => (
      <button key={rule.id} className="rule" onClick={() => remove({ id: rule.id, path: `/rules/${rule.id}?version=1`, name: rule.name })}>
        {rule.name}{rule.tags?.length ? "+tag" : ""}
      </button>
    ));
  }
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const render = async (list = true) => {
    await act(async () => root.render(
      <QueryClientProvider client={client}>{list && <List />}{extra}<Toaster /></QueryClientProvider>,
    ));
    // jsdom cannot open a popover, and refuses focus inside a closed one.
    box.querySelectorAll("[popover]").forEach((el) => el.removeAttribute("popover"));
  };
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
  });
  const names = () => Array.from(box.querySelectorAll(".rule"), (el) => el.textContent);
  const press = (text: string) => act(async () => {
    const found = Array.from(document.querySelectorAll("button")).filter((el) => el.textContent?.startsWith(text));
    found.at(-1)!.click();
  });
  return { a, b, box, calls, client, names, press, render, state };
}

test("undo brings the record back and sends nothing", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Beta");
  // Also gone where it is nested in another record.
  expect(page.names()).toEqual(["Alpha"]);
  expect(page.box.querySelector('[role="status"]')!.textContent).toContain("Deleting Beta");
  expect(page.box.textContent).not.toContain("Deleted");
  await page.press("Undo");
  expect(page.names()).toEqual(["Alpha+tag", "Beta"]);
  await wait(UNDO_MS * 2);
  expect(page.calls).toEqual([]);
});

test("Ctrl+Z undoes the newest delete, but not while typing", async () => {
  const page = open(<input />);
  await page.render();
  await wait();
  await page.press("Alpha");
  await page.press("Beta");
  const key = (target: EventTarget) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await key(page.box.querySelector("input")!);
  expect(page.names()).toEqual([]);
  await key(document.body);
  expect(page.names()).toEqual(["Beta"]);
  await wait(UNDO_MS);
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`]);
});

test("one request goes out when the time is up, even after leaving the page", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Beta");
  await page.render(false);
  await wait(UNDO_MS - 1);
  expect(page.calls).toEqual([]);
  await wait(1);
  expect(page.calls).toEqual([`DELETE /rules/${page.b}?version=1`]);
  expect(page.box.textContent).toContain("Deleted Beta");
  await wait(UNDO_MS * 2);
  expect(page.calls).toHaveLength(1);
});

test("nothing is called deleted until the server answers", async () => {
  const page = open();
  await page.render();
  await wait();
  let answer: (response: Response) => void = () => {};
  page.state.refuse = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
  await page.press("Beta");
  await wait(UNDO_MS);
  expect(page.calls).toHaveLength(1);
  expect(page.box.textContent).toContain("Deleting Beta…");
  expect(page.box.textContent).not.toContain("Undo");
  expect(page.box.textContent).not.toContain("Deleted");
  await act(async () => answer(new Response(null, { status: 204 })));
  expect(page.box.textContent).toContain("Deleted Beta");
});

test.each([
  ["a conflict", () => Response.json({ code: "conflict", message: "Someone changed it.", field: null }, { status: 409 }), "Someone changed it."],
  ["no connection", () => { throw new TypeError("offline"); }, "Unable to reach the server"],
])("after %s the record is back with the reason, until it is closed", async (_, refuse, reason) => {
  const page = open();
  await page.render();
  await wait();
  page.state.refuse = refuse;
  await page.press("Beta");
  await wait(UNDO_MS);
  expect(page.names()).toEqual(["Alpha+tag", "Beta"]);
  await wait(60_000);
  const alert = page.box.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Could not delete Beta.");
  expect(alert.textContent).toContain(reason);
  expect(page.box.textContent).not.toContain("Deleted");
  await act(async () => alert.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!.click());
  expect(alert.textContent).toBe("");
});

test("a refetch while waiting keeps the record hidden", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Beta");
  await act(() => page.client.invalidateQueries());
  expect(page.client.getQueryData<Rule[]>(["rules"])).toHaveLength(2);
  expect(page.names()).toEqual(["Alpha"]);
  await page.press("Undo");
});

test("two waiting deletes are undone and sent separately", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Alpha");
  await wait(3000);
  await page.press("Beta");
  expect(page.names()).toEqual([]);
  await wait(UNDO_MS - 3000);
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`]);
  await page.press("Undo");
  expect(page.names()).toEqual(["Beta"]);
  await wait(UNDO_MS * 2);
  expect(page.calls).toHaveLength(1);
});

test("hover and focus stop the clock", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Beta");
  await wait(5000);
  const toasts = page.box.querySelector(".toasts")!;
  const undo = page.box.querySelector<HTMLButtonElement>(".toast__action")!;
  await act(async () => { toasts.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  await wait(60_000);
  await act(async () => undo.focus());
  await act(async () => { toasts.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })); });
  await wait(60_000);
  expect(page.calls).toEqual([]);
  await act(async () => undo.blur());
  await wait(1999);
  expect(page.calls).toEqual([]);
  await wait(1);
  expect(page.calls).toHaveLength(1);
});

test("undoing one with the focus on it does not freeze the other", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Alpha");
  await page.press("Beta");
  const last = Array.from(page.box.querySelectorAll<HTMLButtonElement>(".toast__action")).at(-1)!;
  await act(async () => last.focus());
  await act(async () => last.click());
  await wait(UNDO_MS);
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`]);
});

test("closing the page sends what is waiting, once, in a way that survives it", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Alpha");
  await page.press("Beta");
  // No waiting here: the page is gone right after this event.
  window.dispatchEvent(new Event("pagehide"));
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`, `DELETE /rules/${page.b}?version=1`]);
  expect(page.state.inits.every((init) => init.keepalive)).toBe(true);
  await wait(UNDO_MS * 2);
  expect(page.calls).toHaveLength(2);
});

test("another write, such as signing out, waits for the deletes before it", async () => {
  const page = open();
  await page.render();
  await wait();
  await page.press("Alpha");
  await page.press("Beta");
  let answer: (response: Response) => void = () => {};
  page.state.refuse = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
  const write = api("POST", "/auth/logout");
  await wait();
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`]);
  page.state.refuse = null;
  await act(async () => answer(new Response(null, { status: 204 })));
  await act(() => write);
  expect(page.calls).toEqual([`DELETE /rules/${page.a}?version=1`, `DELETE /rules/${page.b}?version=1`, "POST /auth/logout"]);
});

test("an open dialog shows the messages itself, because the page behind it cannot be used", async () => {
  const show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = show; });
  const page = open(<Dialog title="Files" onClose={() => {}}>…</Dialog>);
  await page.render();
  await wait();
  await page.press("Beta");
  const undo = page.box.querySelectorAll(".toast__action");
  expect(undo).toHaveLength(1);
  expect(undo[0]!.closest("dialog")).not.toBeNull();
  await page.press("Undo");
});

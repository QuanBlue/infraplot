import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import { Button, Dialog, Dropdown, Form, useUnsavedGuard } from "./ui";

function setup(fail = false, navigateOnSave = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  function Editor() {
    const [open, setOpen] = useState(true);
    const [inner, setInner] = useState(false);
    const close = () => setOpen(false);
    if (!open) return null;
    return (
      <Dialog title="Editor" onClose={close}>
        <Form submit="Save" actions={<Button onClick={close}>Cancel</Button>} onSubmit={async (_, saved) => {
          if (fail) throw new Error("Unable to save");
          if (navigateOnSave) {
            saved();
            await router.navigate("/away");
          } else close();
        }}>
          <input name="title" defaultValue="Original" />
          <Dropdown options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
        </Form>
        <Button onClick={() => setInner(true)}>Open</Button>
        {inner && <Dialog title="Inner" onClose={() => setInner(false)}>
          <form><input name="inner" /></form>
        </Dialog>}
      </Dialog>
    );
  }
  const router = createMemoryRouter([
    { path: "/", element: <Editor /> },
    { path: "/filter", element: <Filter /> },
    { path: "/panel", element: <Panel /> },
    { path: "/away", element: <p>Away</p> },
  ]);
  function Panel() {
    const [failed, setFailed] = useState(false);
    const { modal } = useUnsavedGuard({
      dirty: true,
      onSave: async () => {
        setFailed(true);
        return failed;
      },
    });
    return modal;
  }
  function Filter() {
    const [open, setOpen] = useState(true);
    return open && <Dialog title="Filter" onClose={() => setOpen(false)}><input type="search" /></Dialog>;
  }
  act(() => root.render(<RouterProvider router={router} />));
  onTestFinished(() => {
    act(() => root.unmount());
    router.dispose();
    box.remove();
    HTMLDialogElement.prototype.showModal = original;
    vi.unstubAllGlobals();
  });
  const button = (text: string) => Array.from(box.querySelectorAll("button")).find((el) => el.textContent === text)!;
  const click = (text: string) => act(() => button(text).click());
  const top = () => Array.from(box.querySelectorAll("dialog")).at(-1)!;
  const type = (value = "Draft") => {
    const input = top().querySelector("input")!;
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  };
  const dismiss = (method = "X") => act(() => {
    const el = top();
    if (method === "Escape") el.dispatchEvent(new Event("cancel", { cancelable: true }));
    else if (method === "backdrop") el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    else if (method === "Cancel") button("Cancel").click();
    else el.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
  });
  return { box, click, top, type, dismiss, router };
}

test("clean and reverted dialogs close immediately and dragging out does not dismiss", () => {
  const { top, dismiss, type } = setup();
  const input = type();
  type("Original");
  act(() => {
    input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    top().dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  expect(top().open).toBe(true);
  dismiss();
  expect(top()).toBeUndefined();
});

test.each(["backdrop", "Escape", "X", "Cancel"])("%s guards edits and Stay preserves the field", (method) => {
  const { top, click, dismiss, type } = setup();
  const input = type();
  dismiss(method);
  expect(top().textContent).toContain("Unsaved changes");
  click("Stay");
  expect(input.value).toBe("Draft");
  expect(document.activeElement).toBe(input);
  dismiss(method);
  click("Discard");
  expect(top()).toBeUndefined();
});

test("a forced native close after Escape cannot lose the draft", () => {
  const { type, top, dismiss } = setup();
  const editor = top();
  type();
  dismiss("Escape");
  dismiss("Escape");
  act(() => {
    editor.open = false;
    editor.dispatchEvent(new Event("close"));
  });
  expect(editor.open).toBe(true);
  expect(top().textContent).toContain("Unsaved changes");
});

test.each([true, false])("successful saves close and failed saves remain guarded (failure=%s)", async (fail) => {
  const { type, top, dismiss } = setup(fail);
  type();
  await act(async () => top().querySelector("form")!.requestSubmit());
  if (fail) {
    expect(top().textContent).toContain("Unable to save");
    dismiss();
    expect(top().textContent).toContain("Unsaved changes");
  } else expect(top()).toBeUndefined();
});

test("nested edits are independent and share one route prompt", async () => {
  const { type, click, top, box, dismiss, router } = setup();
  click("Open");
  type();
  dismiss();
  click("Discard");
  expect(top().querySelector("h2")?.textContent).toBe("Editor");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  type();
  click("Open");
  type("Inner draft");
  await act(async () => { await router.navigate("/away"); });
  expect(box.querySelectorAll("dialog")).toHaveLength(3);
  click("Stay");
  dismiss();
  click("Discard");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  await act(async () => { await router.navigate("/away"); });
  click("Discard");
  expect(router.state.location.pathname).toBe("/away");
});

test("filter-only dialogs never prompt", async () => {
  const { type, top, router, dismiss } = setup();
  await act(async () => { await router.navigate("/filter"); });
  type();
  dismiss();
  expect(top()).toBeUndefined();
});

test("custom dropdown selections count as edits", () => {
  const { top, dismiss } = setup();
  act(() => top().querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
  act(() => top().querySelectorAll<HTMLElement>('[role="option"]')[1]!.click());
  dismiss();
  expect(top().textContent).toContain("Unsaved changes");
});

test("a successful submit can navigate before the editor unmounts", async () => {
  const { type, top, router } = setup(false, true);
  type();
  await act(async () => top().querySelector("form")!.requestSubmit());
  expect(router.state.location.pathname).toBe("/away");
  expect(top()).toBeUndefined();
});

test("routing while a local prompt is open shows only one prompt", async () => {
  const { type, dismiss, box, router, click } = setup();
  type();
  dismiss();
  await act(async () => { await router.navigate("/away"); });
  expect(box.querySelectorAll("dialog")).toHaveLength(2);
  click("Stay");
  expect(box.querySelectorAll("dialog")).toHaveLength(1);
  expect(router.state.location.pathname).toBe("/");
});

test("panel Save & continue stays blocked on failure and proceeds on success", async () => {
  const { click, top, router } = setup();
  await act(async () => { await router.navigate("/panel"); });
  await act(async () => { await router.navigate("/away"); });
  await act(async () => { click("Save & continue"); });
  expect(router.state.location.pathname).toBe("/panel");
  expect(top().textContent).toContain("Save & continue");
  await act(async () => { click("Save & continue"); });
  expect(router.state.location.pathname).toBe("/away");
});

test("the dialog title and close button stay outside the scrolling form", () => {
  const { top } = setup();
  expect(top().querySelector(".sheet__head h2")?.textContent).toBe("Editor");
  expect(top().querySelector(".sheet__head button")).toBeTruthy();
  expect(top().querySelector(".sheet__head + .sheet__body form")).toBeTruthy();
});

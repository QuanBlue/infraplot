import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { setLang } from "../lib/i18n";
import { Field, LangSwitch, Secret } from "./ui";

afterEach(() => setLang("en"));

test("a password can be shown and hidden without losing it or submitting the form", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const submit = vi.fn();
  act(() => root.render(<form onSubmit={submit}><Field label="Mật khẩu" name="password" type="password" /></form>));
  const input = box.querySelector("input")!;
  const button = box.querySelector("button")!;
  input.value = "bi-mat";
  expect(input.type).toBe("password");

  act(() => button.click());
  expect(input.type).toBe("text");
  expect(button.getAttribute("aria-label")).toBe("Hide password");

  act(() => button.click());
  expect(input.type).toBe("password");
  expect(input.value).toBe("bi-mat");
  expect(submit).not.toHaveBeenCalled();
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

test("LangSwitch toggles UI labels between VI and EN reactively", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  act(() =>
    root.render(
      <>
        <LangSwitch />
        <Field label="Password" name="password" type="password" required />
      </>,
    ),
  );
  const toggle = box.querySelector<HTMLButtonElement>("button.mono")!;
  const eye = box.querySelector<HTMLButtonElement>(".password button")!;
  expect(toggle.textContent).toBe("EN");
  expect(eye.getAttribute("aria-label")).toBe("Show password");
  expect(box.querySelector("label")?.textContent).toContain("(required)");

  act(() => toggle.click());
  expect(toggle.textContent).toBe("VI");
  expect(eye.getAttribute("aria-label")).toBe("Hiện mật khẩu");
  expect(box.querySelector("label")?.textContent).toContain("(bắt buộc)");

  act(() => root.unmount());
  vi.unstubAllGlobals();
});

test("a secret can be copied from a dialog over plain HTTP", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  const root = createRoot(dialog);
  let copied = "";
  document.execCommand = vi.fn(() => {
    const area = document.activeElement as HTMLTextAreaElement;
    copied = dialog.contains(area) ? area.value : "";
    return true;
  });
  act(() => root.render(<Secret value="abcd-efgh" />));
  const button = dialog.querySelector("button")!;
  expect(navigator.clipboard).toBeUndefined();
  await act(async () => button.click());
  expect(copied).toBe("abcd-efgh");
  expect(button.textContent).toBe("Copied");
  expect(dialog.querySelector("textarea")).toBeNull();
  act(() => root.unmount());
  dialog.remove();
  vi.unstubAllGlobals();
});

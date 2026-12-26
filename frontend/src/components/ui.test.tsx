import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { setLang } from "../lib/i18n";
import { Field, LangSwitch } from "./ui";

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

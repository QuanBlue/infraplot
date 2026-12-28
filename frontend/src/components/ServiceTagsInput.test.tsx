import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ServiceTags, ServiceTagsInput } from "./ServiceTagsInput";

function Editor() {
  const [value, setValue] = useState("");
  return (
    <>
      <ServiceTagsInput value={value} onChange={setValue} />
      <output>{value}</output>
    </>
  );
}

const box = document.createElement("div");
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

function edit() {
  act(() => root.render(<Editor />));
  const input = box.querySelector("input")!;
  act(() => input.focus());
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (key: string) => act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  return { input, type, press, value: () => box.querySelector("output")!.textContent };
}

test("adds filtered suggestions by click and keyboard and removes selected services", () => {
  const { type, press, value } = edit();
  type("proxy");
  act(() => box.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(value()).toBe("HAProxy");
  expect(box.querySelector('[role="listbox"]')!.textContent).not.toContain("HAProxy");
  type("keep");
  press("ArrowDown");
  press("Enter");
  expect(value()).toBe("HAProxy, Keepalived");
  act(() => box.querySelector<HTMLButtonElement>('[aria-label="Remove HAProxy"]')!.click());
  expect(value()).toBe("Keepalived");
  press("Backspace");
  expect(value()).toBe("");
});

test("preserves custom names, deduplicates mixed case and commits the last name on blur", () => {
  const { input, type, press, value } = edit();
  type(" MariaDB 10.11 ");
  press("Enter");
  type("Custom Worker");
  press(",");
  type("custom worker; Redis, redis");
  type("My Agent");
  act(() => input.blur());
  expect(value()).toBe("MariaDB 10.11, Custom Worker, Redis, My Agent");
  expect(box.querySelector('[role="listbox"]')).toBeNull();
});

test("the compact list limits chips while keeping all names in the tooltip", () => {
  const value = "HAProxy, Keepalived, Nginx, Docker, Redis";
  act(() => root.render(<ServiceTags value={value} limit={3} />));
  expect([...box.querySelectorAll(".tag")].map((tag) => tag.textContent)).toEqual(["HAProxy", "Keepalived", "Nginx", "+2"]);
  expect(box.querySelector("span")!.title).toBe(value);
});

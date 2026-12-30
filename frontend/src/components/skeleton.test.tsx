import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { setLang } from "../lib/i18n";
import { SKELETON_DELAY } from "./Skeleton";
import { Loaded } from "./ui";

function setup() {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLang("en");
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const render = (data?: string, skeleton?: "table" | "cards" | "detail") => act(() => root.render(
    <Loaded query={{ data, error: null, isPending: data === undefined, refetch: () => {} }} skeleton={skeleton}>{(text) => <p>{text}</p>}</Loaded>,
  ));
  return { box, render };
}

test.each(["table", "cards", "detail"] as const)("the %s outline holds its space but shows and speaks only after a moment", (shape) => {
  const { box, render } = setup();
  render(undefined, shape);
  const outline = box.querySelector('[aria-busy="true"] > [aria-hidden="true"]')!;
  expect(outline.querySelectorAll(".skeleton").length).toBeGreaterThan(5);
  act(() => vi.advanceTimersByTime(SKELETON_DELAY - 1));
  expect(outline.className).toBe("invisible");
  expect(box.querySelector('[role="status"]')!.textContent).toBe("");
  act(() => vi.advanceTimersByTime(1));
  expect(outline.className).toBe("");
  expect(box.querySelector('[role="status"]')!.textContent).toBe("Loading…");
  render("Ready");
  expect(box.innerHTML).toBe("<p>Ready</p>");
});

test("without a shape the logo is shown", () => {
  const { box, render } = setup();
  render();
  expect(box.querySelector(".loading")).not.toBeNull();
  expect(box.querySelector(".skeleton")).toBeNull();
});

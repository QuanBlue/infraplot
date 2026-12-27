import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

type Side = "top" | "bottom" | "left" | "right";

type TipState = {
  text: string;
  x: number;
  y: number;
  side: Side;
};

/**
 * Shared reusable Tooltip wrapper for explicit tooltip placement.
 * Elements with standard `title` attributes are also upgraded automatically by `<TooltipLayer />`.
 */
export function Tooltip({
  label,
  side,
  children,
  className = "",
}: {
  label: string;
  side?: Side;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`inline-flex ${className}`} data-tooltip={label} data-tooltip-side={side}>
      {children}
    </span>
  );
}

const GAP = 8;
const MARGIN = 10;

function findTipHost(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  let el: Element | null = node;
  while (el) {
    if (el instanceof HTMLElement) {
      const title = el.getAttribute("title");
      if (title && title.trim()) {
        el.setAttribute("data-tooltip", title.trim());
        el.removeAttribute("title");
      }
      const tip = el.getAttribute("data-tooltip");
      if (tip && tip.trim()) {
        if (el.getAttribute("aria-expanded") === "true") return null;
        return el;
      }
    }
    el = el.parentElement;
  }
  return null;
}

function computePosition(host: HTMLElement, pointerY?: number): TipState {
  const text = host.getAttribute("data-tooltip") ?? "";
  const rect = host.getBoundingClientRect();
  const preferred = host.getAttribute("data-tooltip-side") as Side | null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // For tall vertical handles (like the sidebar resize edge), place beside the cursor Y.
  if (rect.height > 160 && rect.width < 32) {
    const y = Math.max(MARGIN + 18, Math.min(vh - MARGIN - 18, pointerY ?? rect.top + rect.height / 2));
    const rightSpace = vw - rect.right;
    if (rightSpace > 180) {
      return { text, x: rect.right + GAP, y, side: "right" };
    }
    return { text, x: rect.left - GAP, y, side: "left" };
  }

  const centerX = Math.max(MARGIN + 40, Math.min(vw - MARGIN - 40, rect.left + rect.width / 2));
  const centerY = Math.max(MARGIN + 18, Math.min(vh - MARGIN - 18, rect.top + rect.height / 2));

  if (preferred === "right" && vw - rect.right > 140) {
    return { text, x: rect.right + GAP, y: centerY, side: "right" };
  }
  if (preferred === "left" && rect.left > 140) {
    return { text, x: rect.left - GAP, y: centerY, side: "left" };
  }
  if (preferred === "bottom" || (preferred !== "top" && rect.top < 48)) {
    return { text, x: centerX, y: rect.bottom + GAP, side: "bottom" };
  }
  return { text, x: centerX, y: rect.top - GAP, side: "top" };
}

/**
 * Global theme-synced tooltip layer.
 * Mount once at the root of the app to replace raw browser `title` tooltips everywhere.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<TipState | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const activeHost = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);
  const lastClosedAt = useRef(0);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!tip || !el) return;
    el.style.left = `${tip.x}px`;
    el.style.top = `${tip.y}px`;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let dx = 0;
    let dy = 0;
    if (rect.right > vw - MARGIN) dx = vw - MARGIN - rect.right;
    else if (rect.left < MARGIN) dx = MARGIN - rect.left;
    if (rect.bottom > vh - MARGIN) dy = vh - MARGIN - rect.bottom;
    else if (rect.top < MARGIN) dy = MARGIN - rect.top;
    if (dx !== 0) el.style.left = `${tip.x + dx}px`;
    if (dy !== 0) el.style.top = `${tip.y + dy}px`;
  }, [tip]);

  useEffect(() => {
    const clearTimer = () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };

    const hide = () => {
      clearTimer();
      if (activeHost.current) {
        activeHost.current = null;
        lastClosedAt.current = Date.now();
      }
      setTip(null);
    };

    const showFor = (host: HTMLElement, pointerY?: number) => {
      if (activeHost.current === host || host.getAttribute("aria-expanded") === "true") return;
      clearTimer();
      activeHost.current = host;
      const delay = Date.now() - lastClosedAt.current < 240 ? 60 : 280;
      timer.current = window.setTimeout(() => {
        if (host.getAttribute("aria-expanded") === "true") {
          hide();
          return;
        }
        if (activeHost.current !== host || !host.isConnected) return;
        const text = host.getAttribute("data-tooltip")?.trim();
        if (!text) return;
        setTip(computePosition(host, pointerY));
      }, delay);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const host = findTipHost(event.target);
      if (!host) {
        hide();
        return;
      }
      showFor(host, event.clientY);
    };

    const onPointerOut = (event: PointerEvent) => {
      const host = activeHost.current;
      if (!host) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (next && host.contains(next)) return;
      hide();
    };

    const onFocusIn = (event: FocusEvent) => {
      const host = findTipHost(event.target);
      if (host) showFor(host);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);

    return () => {
      clearTimer();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!tip) return null;

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className={`app-tooltip app-tooltip--${tip.side}`}
      style={{ left: tip.x, top: tip.y }}
    >
      {tip.text}
    </div>
  );
}

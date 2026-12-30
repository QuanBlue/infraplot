import { useDialogSelection } from "./dialogEdits";
import {
  Children,
  type ReactElement,
  type ReactNode,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";

export type DropdownOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

type MenuRect = {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  openUp: boolean;
};

/** Extract `{ value, label, disabled }` items from standard `<option>` JSX children. */
export function optionsFromChildren(children: ReactNode): DropdownOption[] {
  const out: DropdownOption[] = [];
  const walk = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      const el = child as ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>;
      if (el.type === "option") {
        const text = extractText(el.props.children);
        const value = el.props.value !== undefined ? String(el.props.value) : text;
        out.push({ value, label: text, disabled: !!el.props.disabled });
      } else if (el.props.children) {
        walk(el.props.children);
      }
    });
  };
  walk(children);
  return out;
}

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    return extractText(el.props.children);
  }
  return "";
}

export function Dropdown({
  id,
  name,
  value,
  defaultValue,
  options,
  placeholder,
  onChange,
  disabled,
  required,
  compact,
  className = "",
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  options: readonly DropdownOption[];
  placeholder?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  compact?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}) {
  const controlled = value !== undefined;
  const fallbackInitial = defaultValue ?? options.find((o) => !o.disabled)?.value ?? "";
  const [internal, setInternal] = useState(fallbackInitial);
  const current = controlled ? value : internal;

  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [rect, setRect] = useState<MenuRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const selectedOption = useMemo(() => options.find((o) => o.value === current), [options, current]);

  const track = useDialogSelection(current);
  const pick = (next: string) => {
    track(next, triggerRef.current);
    if (!controlled) setInternal(next);
    onChange?.(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const openMenu = () => {
    if (disabled || !options.length) return;
    const idx = Math.max(
      0,
      options.findIndex((o) => o.value === current && !o.disabled),
    );
    setHighlight(idx);
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const measure = () => {
      const box = triggerRef.current?.getBoundingClientRect();
      if (!box) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 5;
      const margin = 10;
      const spaceBelow = vh - box.bottom - gap - margin;
      const spaceAbove = box.top - gap - margin;
      const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(120, Math.min(280, openUp ? spaceAbove : spaceBelow));
      const width = Math.min(vw - margin * 2, Math.max(box.width, compact ? 92 : 168));
      const left = Math.max(margin, Math.min(vw - margin - width, box.left));
      const top = openUp ? box.top - gap : box.bottom + gap;
      setRect({ left, top, width, maxHeight, openUp });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, compact]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector(`[data-idx="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, highlight]);

  const moveHighlight = (step: 1 | -1) => {
    if (!options.length) return;
    let next = highlight;
    for (let i = 0; i < options.length; i++) {
      next = (next + step + options.length) % options.length;
      if (!options[next]?.disabled) {
        setHighlight(next);
        return;
      }
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(-1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const opt = options[highlight];
      if (opt && !opt.disabled) pick(opt.value);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  const portalHost = triggerRef.current?.closest("dialog") ?? document.body;

  return (
    <>
      {name && <input type="hidden" name={name} value={current} required={required} />}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        className={`dd-trigger ${compact ? "dd-trigger--sm" : ""} ${open ? "is-open" : ""} ${className}`}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
      >
        <span className={`dd-trigger__label ${!selectedOption ? "text-muted" : ""}`}>
          {selectedOption?.label ?? placeholder ?? ""}
        </span>
        <Icon name="down" size={14} className={`dd-trigger__chev ${open ? "is-open" : ""}`} />
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            className={`dd-menu scroll-hover ${rect.openUp ? "dd-menu--up" : ""}`}
            style={{
              left: rect.left,
              top: rect.top,
              width: rect.width,
              maxHeight: rect.maxHeight,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === current;
              const isActive = idx === highlight;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  role="option"
                  data-idx={idx}
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  className={`dd-opt ${isSelected ? "is-selected" : ""} ${isActive ? "is-active" : ""}`}
                  onMouseEnter={() => setHighlight(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => !opt.disabled && pick(opt.value)}
                >
                  <span className="dd-opt__label">{opt.label}</span>
                  {isSelected && <Icon name="check" size={14} className="dd-opt__check" />}
                </button>
              );
            })}
          </div>,
          portalHost,
        )}
    </>
  );
}

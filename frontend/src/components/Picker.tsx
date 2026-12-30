import { useDialogSelection } from "./dialogEdits";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { useField } from "./ui";

export interface Option {
  id: string;
  name: string;
  detail?: string;
}

type MenuRect = {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  openUp: boolean;
};

const LIMIT = 40;

/** A text box that finds one record in a long list, and can add a new one. */
export function Picker(props: {
  label: string;
  name: string;
  options: Option[];
  value: string;
  onChange: (id: string) => void;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  /** Offers to create what was typed; returns the new id. */
  onCreate?: (name: string) => Promise<string>;
}) {
  const t = useT();
  const { options, value, onCreate } = props;
  const track = useDialogSelection(value);
  const onChange = (next: string) => {
    track(next, input.current);
    props.onChange(next);
  };
  const field = useField(props.name, props.hint);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState("");
  const [rect, setRect] = useState<MenuRect | null>(null);

  const open = query !== null;
  const selected = options.find((option) => option.id === value);
  const typed = query?.trim() ?? "";
  const found = !open ? [] : options.filter((option) => matches(query, option.name, option.detail)).slice(0, LIMIT);
  const exact = found.some((option) => option.name.toLowerCase() === typed.toLowerCase());
  const canCreate = !!onCreate && typed.length > 0 && !exact;
  const total = found.length + (canCreate ? 1 : 0);

  useLayoutEffect(() => {
    if (!open || !input.current) return;
    const measure = () => {
      const box = input.current?.getBoundingClientRect();
      if (!box) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 5;
      const margin = 10;
      const spaceBelow = vh - box.bottom - gap - margin;
      const spaceAbove = box.top - gap - margin;
      const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(120, Math.min(260, openUp ? spaceAbove : spaceBelow));
      const width = Math.min(vw - margin * 2, Math.max(box.width, 220));
      const left = Math.max(margin, Math.min(vw - margin - width, box.left));
      const top = openUp ? box.top - gap : box.bottom + gap;
      setRect({ left, top, width, maxHeight, openUp });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector(`#${CSS.escape(`${listId}-${at}`)}`)?.scrollIntoView({ block: "nearest" });
  }, [open, at, listId]);

  const choose = async (index: number) => {
    const option = found[index];
    setFailed("");
    if (option) onChange(option.id);
    else if (canCreate) {
      try {
        onChange(await onCreate(typed));
      } catch (error) {
        setFailed(error instanceof Error ? error.message : t("Chưa thêm được.", "Could not add item."));
        return;
      }
    }
    setQuery(null);
  };

  const portalHost = input.current?.closest("dialog") ?? document.body;

  return (
    <div className="form-field relative">
      <label htmlFor={field.id}>
        {props.label}
        {props.required && <span className="font-normal text-muted"> {t("(bắt buộc)", "(required)")}</span>}
      </label>
      <div className="relative">
        <input
          ref={input}
          {...field.props}
          className="input !pr-8"
          role="combobox"
          autoComplete="off"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && total ? `${listId}-${at}` : undefined}
          required={props.required}
          placeholder={props.placeholder ?? t("Gõ để tìm", "Type to search")}
          value={query ?? selected?.name ?? ""}
          onFocus={() => {
            setQuery("");
            setAt(0);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setAt(0);
          }}
          onBlur={() => setQuery(null)}
          onKeyDown={(event) => {
            if (!open) {
              if (event.key === "ArrowDown") setQuery("");
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setQuery(null);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (total) setAt((at + (event.key === "ArrowDown" ? 1 : total - 1)) % total);
            } else if (event.key === "Enter") {
              event.preventDefault();
              void choose(at);
            }
          }}
        />
        <Icon
          name="down"
          size={14}
          className={`dd-trigger__chev pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 ${open ? "is-open" : ""}`}
        />
      </div>
      {open &&
        rect &&
        createPortal(
          <ul
            ref={menuRef}
            id={listId}
            role="listbox"
            aria-label={props.label}
            className={`dd-menu scroll-hover m-0 list-none ${rect.openUp ? "dd-menu--up" : ""}`}
            style={{
              left: rect.left,
              top: rect.top,
              width: rect.width,
              maxHeight: rect.maxHeight,
            }}
            // Keeps the text box focused while an option is pressed.
            onMouseDown={(event) => event.preventDefault()}
          >
            {!props.required && value && (
              <li className="dd-opt text-muted" onClick={() => (onChange(""), setQuery(null))}>
                <span>{t("Bỏ chọn", "Clear selection")}</span>
              </li>
            )}
            {found.map((option, index) => {
              const isSelected = option.id === value;
              return (
                <li
                  key={option.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  className={`dd-opt ${isSelected ? "is-selected" : ""} ${index === at ? "is-active" : ""}`}
                  onMouseEnter={() => setAt(index)}
                  onClick={() => void choose(index)}
                >
                  <span className="min-w-0 flex-1 truncate">{option.name}</span>
                  {option.detail && <span className="max-w-[45%] truncate text-[12px] text-muted">{option.detail}</span>}
                  {isSelected && <Icon name="check" size={14} className="dd-opt__check" />}
                </li>
              );
            })}
            {canCreate && (
              <li
                id={`${listId}-${found.length}`}
                role="option"
                aria-selected={false}
                className={`dd-opt text-accent ${at === found.length ? "is-active" : ""}`}
                onMouseEnter={() => setAt(found.length)}
                onClick={() => void choose(found.length)}
              >
                <span className="truncate">{t(`Thêm mới "${typed}"`, `Create "${typed}"`)}</span>
              </li>
            )}
            {total === 0 && <li className="px-2.5 py-2 text-[12.5px] text-muted">{t("Không có kết quả.", "No results.")}</li>}
          </ul>,
          portalHost,
        )}
      {failed ? (
        <span role="alert" className="field-error">
          {failed}
        </span>
      ) : (
        field.note
      )}
    </div>
  );
}

import { useId, useRef, useState } from "react";
import { matches } from "../lib/format";
import { useField } from "./ui";

export interface Option {
  id: string;
  name: string;
  detail?: string;
}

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
  const { options, value, onChange, onCreate } = props;
  const field = useField(props.name, props.hint);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState("");

  const selected = options.find((option) => option.id === value);
  const typed = query?.trim() ?? "";
  const found = query === null ? [] : options.filter((option) => matches(query, option.name, option.detail)).slice(0, LIMIT);
  const exact = found.some((option) => option.name.toLowerCase() === typed.toLowerCase());
  const canCreate = !!onCreate && typed.length > 0 && !exact;
  const total = found.length + (canCreate ? 1 : 0);

  const choose = async (index: number) => {
    const option = found[index];
    setFailed("");
    if (option) onChange(option.id);
    else if (canCreate) {
      try {
        onChange(await onCreate(typed));
      } catch (error) {
        setFailed(error instanceof Error ? error.message : "Chưa thêm được.");
        return;
      }
    }
    setQuery(null);
  };

  return (
    <div className="form-field relative">
      <label htmlFor={field.id}>
        {props.label}
        {props.required && <span className="font-normal text-muted"> (bắt buộc)</span>}
      </label>
      <input
        ref={input}
        {...field.props}
        className="input"
        role="combobox"
        autoComplete="off"
        aria-expanded={query !== null}
        aria-controls={listId}
        aria-activedescendant={query !== null && total ? `${listId}-${at}` : undefined}
        required={props.required}
        placeholder={props.placeholder ?? "Gõ để tìm"}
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
          if (query === null) {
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
      {query !== null && (
        <ul
          id={listId}
          role="listbox"
          aria-label={props.label}
          className="popover top-[62px] right-0 left-0 max-h-60 overflow-auto"
          // Keeps the text box focused while an option is pressed.
          onMouseDown={(event) => event.preventDefault()}
        >
          {!props.required && value && (
            <li className="list-item text-muted" onClick={() => (onChange(""), setQuery(null))}>
              Bỏ chọn
            </li>
          )}
          {found.map((option, index) => (
            <li
              key={option.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.id === value}
              className={`list-item ${index === at ? "is-active" : ""}`}
              onMouseEnter={() => setAt(index)}
              onClick={() => choose(index)}
            >
              <span className="min-w-0 flex-1 truncate">{option.name}</span>
              <span className="truncate text-muted">{option.detail}</span>
            </li>
          ))}
          {canCreate && (
            <li
              id={`${listId}-${found.length}`}
              role="option"
              aria-selected={false}
              className={`list-item text-accent ${at === found.length ? "is-active" : ""}`}
              onMouseEnter={() => setAt(found.length)}
              onClick={() => choose(found.length)}
            >
              Thêm mới "{typed}"
            </li>
          )}
          {total === 0 && <li className="px-2.5 py-1.5 text-muted">Không có kết quả.</li>}
        </ul>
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

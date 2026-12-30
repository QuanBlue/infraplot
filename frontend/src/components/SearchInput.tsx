import { useState, type InputHTMLAttributes } from "react";

/** Search box whose value lives in the URL. The router commits a new URL a moment after the keystroke,
 * so the typed text is held here until the field loses focus: no lost letters, jumping caret or broken Vietnamese input. */
export function SearchInput({ value, onSearch, className = "", ...props }: {
  value: string; onSearch: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "type">) {
  const [draft, setDraft] = useState<string>();
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value === draft) setDraft(undefined);
  }
  return (
    <input
      {...props}
      type="search"
      className={`input ${className}`}
      value={draft ?? value}
      onChange={(event) => {
        setDraft(event.target.value);
        onSearch(event.target.value);
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

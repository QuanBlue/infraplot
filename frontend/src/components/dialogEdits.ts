import { createContext, useContext, useId } from "react";

export type DialogEdits = {
  close: () => void;
  requestClose: () => void;
  saved: () => void;
  change: (key: string | Element, before: string, after: string) => void;
};

export const DialogContext = createContext<DialogEdits | null>(null);

// Custom pickers commit a value without dispatching a native input event.
// Their temporary search strings are deliberately excluded.
export function useDialogSelection(current: string) {
  const dialog = useContext(DialogContext);
  const id = useId();
  return (next: string, trigger: HTMLElement | null) => {
    const form = trigger?.closest("form");
    if (form && form.closest("dialog") === trigger?.closest("dialog")) dialog?.change(id, current, next);
  };
}

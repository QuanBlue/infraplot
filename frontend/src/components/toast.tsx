import { useSyncExternalStore } from "react";

let current = { id: 0, text: "" };
let timer: ReturnType<typeof setTimeout>;
const listeners = new Set<() => void>();
const set = (text: string) => {
  current = { id: current.id + 1, text };
  for (const listener of listeners) listener();
};

/** Briefly confirms something that already happened. Errors belong next to their cause. */
export function toast(text: string) {
  clearTimeout(timer);
  set(text);
  timer = setTimeout(() => set(""), 3500);
}

export function Toaster() {
  const { id, text } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
  return (
    <div role="status">
      {text && (
        <div key={id} className="toast">
          {text}
        </div>
      )}
    </div>
  );
}

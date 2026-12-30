import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";

/** One message at the bottom of the screen. `ms` is how long it stays; without it, until someone closes it. */
export type Note = {
  id: string;
  text: string;
  ms?: number;
  /** Runs when the time is up, instead of just removing the message. */
  onExpire?: () => void;
  onUndo?: () => void;
  error?: boolean;
};

type Shown = Note & { left?: number; since?: number; timer?: ReturnType<typeof setTimeout> };

let notes: readonly Shown[] = [];
let paused = false;
let count = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const publish = (next: readonly Shown[]) => {
  notes = next;
  for (const listener of listeners) listener();
};

function start(note: Shown) {
  if (note.left === undefined || paused) return;
  note.since = Date.now();
  note.timer = setTimeout(() => {
    if (note.onExpire) note.onExpire();
    else dropNote(note.id);
  }, note.left);
}

/** Timers all stop together, so messages still end in the order they appeared. */
function pause(on: boolean) {
  if (on === paused) return;
  paused = on;
  for (const note of notes) {
    if (note.left === undefined) continue;
    if (on) {
      clearTimeout(note.timer);
      note.left = Math.max(0, note.left - (Date.now() - (note.since ?? Date.now())));
    } else start(note);
  }
}

/** Shows a message, or replaces the one with the same id in place. */
export function showNote(note: Note) {
  const shown: Shown = { ...note, left: note.ms };
  const old = notes.find((item) => item.id === note.id);
  clearTimeout(old?.timer);
  publish(old ? notes.map((item) => (item === old ? shown : item)) : [...notes, shown]);
  start(shown);
}

export function dropNote(id: string) {
  const note = notes.find((item) => item.id === id);
  if (!note) return;
  clearTimeout(note.timer);
  publish(notes.filter((item) => item !== note));
}

/** Briefly confirms something that already happened. Errors belong next to their cause. */
export function toast(text: string) {
  dropNote("toast");
  if (text) showNote({ id: "toast", text, ms: 3500 });
}

/** For a failure whose cause is no longer on screen. Stays until closed. */
export function toastError(text: string) {
  showNote({ id: `error-${++count}`, text, error: true });
}

// An open dialog makes the rest of the page unreachable, so it brings its own Toaster
// and only the newest one shows the messages. The page itself comes last.
let hosts: readonly symbol[] = [];
const hostListeners = new Set<() => void>();
const subscribeHosts = (listener: () => void) => {
  hostListeners.add(listener);
  return () => void hostListeners.delete(listener);
};
const publishHosts = (next: readonly symbol[]) => {
  hosts = next;
  for (const listener of hostListeners) listener();
};

export function Toaster({ inDialog = false }: { inDialog?: boolean }) {
  const t = useT();
  const [host] = useState(() => Symbol("toaster"));
  const box = useRef<HTMLDivElement>(null);
  const all = useSyncExternalStore(subscribe, () => notes);
  const active = useSyncExternalStore(subscribeHosts, () => hosts.at(-1) === host);
  const shown = active ? all : [];

  useEffect(() => {
    const el = box.current;
    // On top of everything. A dialog opens in a layout effect, so this has to come after it.
    el?.showPopover?.();
    publishHosts(inDialog ? [...hosts, host] : [host, ...hosts]);
    return () => {
      publishHosts(hosts.filter((item) => item !== host));
      el?.hidePopover?.();
      pause(false);
    };
  }, [host, inDialog]);

  // Removing the message under the pointer or the focus sends no leave event.
  const settle = () => {
    const el = box.current;
    if (el && active) pause(el.contains(document.activeElement) || el.matches(":hover"));
  };
  useEffect(settle, [all, active]);

  // The message sits far from the button that was pressed, so the keyboard gets a shortcut.
  const undo = shown.findLast((note) => note.onUndo)?.onUndo;
  useEffect(() => {
    if (!undo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select"))) return;
      event.preventDefault();
      undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  const line = (note: Shown) => (
    <div key={note.id} className={`toast ${note.error ? "toast--error" : ""}`}>
      <span className="toast__text">{note.text}</span>
      {note.onUndo && (
        <button type="button" className="toast__action" aria-keyshortcuts="Control+Z" title="Ctrl+Z" onClick={note.onUndo}>
          {t("Hoàn tác", "Undo")}
          <span className="sr-only">{t(" (hoặc nhấn Ctrl+Z)", " (or press Ctrl+Z)")}</span>
        </button>
      )}
      {note.error && (
        <button type="button" className="toast__close" aria-label={t("Đóng thông báo", "Dismiss")} onClick={() => dropNote(note.id)}>
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
  return (
    <div
      ref={box}
      popover="manual"
      className="toasts"
      onMouseEnter={() => pause(true)}
      onMouseLeave={() => pause(!!box.current?.contains(document.activeElement))}
      onFocus={() => pause(true)}
      onBlur={(event) => pause(event.currentTarget.contains(event.relatedTarget) || event.currentTarget.matches(":hover"))}
    >
      <div role="alert" className="toasts__list">{shown.filter((note) => note.error).map(line)}</div>
      <div role="status" aria-atomic="false" className="toasts__list">{shown.filter((note) => !note.error).map(line)}</div>
    </div>
  );
}

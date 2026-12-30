/**
 * Delete with Undo.
 *
 * The server deletes for good, so the request waits about 7 seconds and Undo simply never sends it.
 *
 *   const rows = useKept(useQuery({ ... }));        // drops records that are being deleted, at any depth
 *   const remove = useUndoDelete();
 *   <Button onClick={() => remove({ id: rule.id, path: `/firewall/${rule.id}`, name: rule.source })}>…</Button>
 *
 * - Every query that shows the record goes through useKept; the hooks in api/queries.ts already do.
 * - `path` is the usual DELETE address, with `?version=` where the server asks for one.
 * - `name` is what the messages call the record; `release` says "released" instead of "deleted". Do not add a toast, a refresh or an error message:
 *   the helper says "deleted" only once the server agrees, reloads the data, and on failure brings
 *   the record back with the server's reason.
 * - remove() returns at once. Close a panel or clear a selection right after it, and pass `onUndo`
 *   to open it again.
 * - Keep a confirmation in front only when deleting affects other records.
 * - Any other write through api/client.ts sends waiting deletes first. Before a raw fetch() that
 *   writes, call `await flushDeletes()` from api/client.ts.
 * - Not for accounts, permissions, credentials, sessions or whole projects.
 */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { deleteNow, holdDeletes } from "../api/client";
import { tx } from "../lib/i18n";
import { dropNote, showNote, toast, toastError } from "./toast";

export const UNDO_MS = 7000;

export type UndoableDelete = {
  id: string;
  path: string;
  name: string;
  /** Words the messages as giving something back, for addresses. */
  release?: boolean;
  onUndo?: () => void;
};
type Pending = UndoableDelete & { client: QueryClient; sent?: Promise<void> };

const pending = new Map<string, Pending>();
/** Being deleted, or deleted since the page opened. Ids are never used twice. */
let hidden: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const hide = (id: string, on: boolean) => {
  const next = new Set(hidden);
  if (on) next.add(id);
  else next.delete(id);
  hidden = next;
  for (const listener of listeners) listener();
};

/** Deletes reach the server one after another, in the order they were made. */
let queue: Promise<void> = Promise.resolve();

const noteId = (item: Pending) => `delete-${item.id}`;

function send(item: Pending) {
  item.sent ??= deleteNow(item.path).then(
    () => {
      toast(item.release ? tx(`Đã thu hồi ${item.name}`, `Released ${item.name}`) : tx(`Đã xóa ${item.name}`, `Deleted ${item.name}`));
      finish(item);
    },
    (error: unknown) => {
      hide(item.id, false);
      const reason = error instanceof Error ? error.message : "";
      const failed = item.release
        ? tx(`Chưa thu hồi được ${item.name}.`, `Could not release ${item.name}.`)
        : tx(`Chưa xóa được ${item.name}.`, `Could not delete ${item.name}.`);
      toastError(`${failed} ${reason}`.trim());
      finish(item);
    },
  );
  return item.sent;
}

function finish(item: Pending) {
  pending.delete(item.id);
  dropNote(noteId(item));
  void item.client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "me" });
}

const committed = new WeakSet<Pending>();
function commit(item: Pending) {
  if (committed.has(item)) return;
  committed.add(item);
  showNote({
    id: noteId(item),
    text: item.release ? tx(`Đang thu hồi ${item.name}…`, `Releasing ${item.name}…`) : tx(`Đang xóa ${item.name}…`, `Deleting ${item.name}…`),
  });
  queue = queue.then(() => send(item));
}

function flush() {
  if (!pending.size) return undefined;
  for (const item of pending.values()) commit(item);
  return queue;
}

holdDeletes(flush);
// Leaving the page cannot wait for answers, so whatever is left goes out at once.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const item of pending.values()) {
      commit(item);
      void send(item);
    }
  });
}

export function deleteWithUndo(client: QueryClient, record: UndoableDelete) {
  if (pending.has(record.id)) return;
  const item: Pending = { ...record, client };
  pending.set(item.id, item);
  hide(item.id, true);
  showNote({
    id: noteId(item),
    text: item.release ? tx(`Sẽ thu hồi ${item.name}`, `Releasing ${item.name}`) : tx(`Sẽ xóa ${item.name}`, `Deleting ${item.name}`),
    ms: UNDO_MS,
    onExpire: () => commit(item),
    onUndo: () => {
      if (committed.has(item)) return;
      pending.delete(item.id);
      dropNote(noteId(item));
      hide(item.id, false);
      toast(tx(`Đã giữ lại ${item.name}`, `Kept ${item.name}`));
      item.onUndo?.();
    },
  });
}

export function useUndoDelete() {
  const client = useQueryClient();
  return (record: UndoableDelete) => deleteWithUndo(client, record);
}

/** The same data without the hidden records. Unchanged parts keep their identity. */
function prune<T>(value: T, ids: ReadonlySet<string>): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next: unknown[] = [];
    for (const item of value) {
      if (item && typeof item === "object" && ids.has((item as { id: string }).id)) {
        changed = true;
        continue;
      }
      const kept = prune(item as unknown, ids);
      if (kept !== item) changed = true;
      next.push(kept);
    }
    return changed ? (next as T) : value;
  }
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(source)) {
      const kept = prune(source[key], ids);
      if (kept !== source[key]) (copy ??= { ...source })[key] = kept;
    }
    return copy ? (copy as T) : value;
  }
  return value;
}

/** Wraps a query result so records being deleted are gone from it, even after a refetch. */
export function useKept<Q extends { data?: unknown }>(query: Q): Q {
  const ids = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => hidden,
  );
  const { data } = query;
  const kept = useMemo(() => (ids.size ? prune(data, ids) : data), [data, ids]);
  return kept === data ? query : { ...query, data: kept };
}

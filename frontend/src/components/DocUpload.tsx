import { useEffect, useRef, useState } from "react";
import { api, upload } from "../api/client";
import type { ProjectDocDetail, ProjectDocRow } from "../api/types";
import { DOC_CATEGORIES, MAX_FILE_BYTES, type DocFolder, type UploadItem, allFolders, docParts, droppedItems, folderName, folderNames, folderParts, joinPath, pathFits, pickedItems } from "../lib/docFolders";
import { fileSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { toast } from "./toast";
import { Button, Dialog, ErrorMessage } from "./ui";

export const FolderIcon = ({ size = 16 }: { size?: number }) => (
  <Icon name="directory" size={size} className="flex-none fill-current !text-warn [fill-opacity:0.2]" />
);

/** Every folder that can be chosen, the usual ones included even while they are empty. */
function choices(folders: DocFolder[]): string[][] {
  const seen = new Set<string>();
  const found = allFolders(folders).map((folder) => folder.parts).filter((parts) => {
    const path = parts.join("/");
    return !seen.has(path) && seen.add(path);
  });
  return [...found, ...DOC_CATEGORIES.filter((item) => !seen.has(item.key)).map((item) => [item.key])];
}

export function FolderPicker({ folders, value, onChange, disabled, label, without }: {
  folders: DocFolder[];
  value: string;
  onChange: (path: string) => void;
  disabled?: boolean;
  label: string;
  /** A folder cannot go into itself. */
  without?: string;
}) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("input:checked")?.closest("label")?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const rows = [[], ...choices(folders)].filter((parts) => {
    const path = parts.join("/");
    return !without || (path !== without && !path.startsWith(`${without}/`));
  });
  return (
    <div className="form-field">
      <span className="text-[13px] font-medium" id="folder-picker-label">{label}</span>
      <div ref={list} role="radiogroup" aria-labelledby="folder-picker-label" className="max-h-[210px] overflow-y-auto rounded-lg border border-border-strong p-1">
        {rows.map((parts) => {
          const path = parts.join("/");
          return (
            <label
              key={path}
              style={{ paddingLeft: 8 + Math.max(0, parts.length - 1) * 18 }}
              className="relative flex cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-[13px] hover:bg-subtle has-[:checked]:bg-accent-soft has-[:checked]:font-semibold has-[:checked]:text-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent"
            >
              <input type="radio" name="folder" className="sr-only" value={path} checked={value === path} disabled={disabled} onChange={() => onChange(path)} />
              {parts.length ? <FolderIcon /> : <Icon name="docs" size={15} className="flex-none text-muted" />}
              <span className="min-w-0 [overflow-wrap:anywhere]">{folderName(parts, t)}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** A new folder starts with the access of the folder it is in. */
const inherited = (docs: ProjectDocRow[], parts: string[]) => {
  for (let i = parts.length; i > 0; i--) {
    const doc = docs.find((item) => docParts(item).join("/") === parts.slice(0, i).join("/"));
    if (doc) return doc.restricted;
  }
  return false;
};

async function createFolder(projectId: string, parts: string[], restricted: boolean, summary: string) {
  const { doc } = await api<ProjectDocDetail>("POST", `/projects/${projectId}/docs`, {
    title: parts.at(-1), category: parts.slice(0, -1).join("/"), tags: [], kind: "file", content: "", status: "published", pinned: false, restricted, summary,
  });
  return doc.id;
}

function RestrictField({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px]">
      <input type="checkbox" className="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <Icon name="lock" size={13} />{t("Thư mục mới chỉ Admin, Owner và BO xem được", "Only Admin, Owner and BO can view the new folder")}
    </label>
  );
}

export function NewFolderDialog({ projectId, docs, folders, parent: start, onClose, onCreated }: {
  projectId: string;
  docs: ProjectDocRow[];
  folders: DocFolder[];
  parent: string;
  onClose: () => void;
  onCreated: (docId: string) => void;
}) {
  const t = useT();
  const [parent, setParent] = useState(start);
  const [name, setName] = useState("");
  const [restricted, setRestricted] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const parts = joinPath(folderParts(parent), name);
  const isRestricted = restricted ?? inherited(docs, folderParts(parent));
  const submit = async () => {
    if (!folderParts(name).length) return;
    if (docs.some((doc) => docParts(doc).join("/") === parts.join("/"))) {
      setError(new Error(t("Đã có thư mục tên này.", "There is already a folder with this name.")));
      return;
    }
    if (!pathFits(parts)) {
      setError(new Error(t("Tên hoặc đường dẫn quá dài.", "The name or path is too long.")));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onCreated(await createFolder(projectId, parts, isRestricted, t("Tạo thư mục", "Folder created")));
    } catch (failure) {
      setError(failure);
      setSaving(false);
    }
  };
  return (
    <Dialog title={t("Thư mục mới", "New folder")} onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <ErrorMessage error={error} />
        <div className="form-field">
          <label htmlFor="folder-name">{t("Tên thư mục", "Folder name")}</label>
          <input id="folder-name" data-autofocus className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <FolderPicker label={t("Nằm trong", "Inside")} folders={folders} value={parent} disabled={saving} onChange={setParent} />
        <RestrictField checked={isRestricted} disabled={saving} onChange={setRestricted} />
        <div className="form-actions flex justify-end gap-2">
          <Button disabled={saving} onClick={onClose}>{t("Hủy", "Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={saving || !folderParts(name).length}>{saving ? t("Đang tạo…", "Creating…") : t("Tạo thư mục", "Create folder")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

type State = "waiting" | "sending" | "done" | { error: string };
type Row = { item: UploadItem; state: State };

export function DocUpload({ projectId, docs, folders, parent: start, initial, auto, onClose, onChanged }: {
  projectId: string;
  docs: ProjectDocRow[];
  folders: DocFolder[];
  parent: string;
  initial: UploadItem[];
  /** The folder is settled already, so the upload starts by itself. */
  auto?: boolean;
  onClose: () => void;
  onChanged: (docId: string | null) => void;
}) {
  const t = useT();
  const [parent, setParent] = useState(start);
  const [below, setBelow] = useState<string | null>(null);
  const [restricted, setRestricted] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Row[]>(() => initial.map((item) => ({ item, state: "waiting" })));
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // As it was before this upload, so files it adds are not mistaken for ones already here.
  const [before] = useState(() => {
    const found = new Map<string, { id: string; names: Set<string> }>();
    for (const doc of [...docs].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const path = docParts(doc).join("/");
      if (!found.has(path)) found.set(path, { id: doc.id, names: new Set(doc.files.map((file) => file.name)) });
    }
    return found;
  });
  const made = useRef(new Map<string, string>());

  const base = joinPath(folderParts(parent), below ?? "");
  const target = (item: UploadItem) => joinPath(base, item.folder);
  const skipReason = (item: UploadItem) => {
    const parts = target(item);
    if (item.file.size > MAX_FILE_BYTES) return t("Quá 25 MB", "Over 25 MB");
    if (item.file.size === 0) return t("Tệp rỗng", "Empty file");
    if (item.file.name.length > 200 || !pathFits(parts)) return t("Tên hoặc đường dẫn quá dài", "Name or path too long");
    return before.get(parts.join("/"))?.names.has(item.file.name) ? t("Đã có sẵn", "Already here") : "";
  };
  const nowhere = rows.some(({ item }) => !target(item).length);
  const pending = rows.filter(({ item, state }) => state !== "done" && !skipReason(item));
  const done = rows.filter(({ state }) => state === "done").length;
  const failed = rows.some(({ state }) => typeof state === "object");
  const locked = running || done > 0;
  const fresh = pending.find(({ item }) => target(item).length && !before.has(target(item).join("/")));
  const isRestricted = restricted ?? inherited(docs, base);

  const add = (items: UploadItem[]) => setRows((now) => {
    const known = new Set(now.map(({ item }) => `${item.folder}/${item.file.name}`));
    return [...now, ...items.filter((item) => !known.has(`${item.folder}/${item.file.name}`)).map((item): Row => ({ item, state: "waiting" }))];
  });

  const send = async () => {
    setRunning(true);
    setError(null);
    const sent = new Set<string>();
    let missed = 0;
    let last: string | null = null;
    for (const { item } of pending) {
      const mark = (state: State) => setRows((now) => now.map((row) => row.item === item ? { ...row, state } : row));
      mark("sending");
      try {
        const parts = target(item);
        const path = parts.join("/");
        let id = before.get(path)?.id ?? made.current.get(path);
        if (!id) {
          id = await createFolder(projectId, parts, restricted ?? inherited(docs, parts), t("Tạo thư mục", "Folder created"));
          made.current.set(path, id);
        }
        await upload(`/docs/${id}/files?name=${encodeURIComponent(item.file.name)}`, item.file);
        sent.add(id);
        last ??= id;
        mark("done");
      } catch (failure) {
        missed++;
        mark({ error: failure instanceof Error ? failure.message : String(failure) });
      }
    }
    // A folder made for files that never arrived is not left behind empty.
    for (const [path, id] of made.current) {
      if (sent.has(id) || rows.some(({ item, state }) => state === "done" && target(item).join("/") === path)) continue;
      await api("DELETE", `/docs/${id}`).then(() => made.current.delete(path), () => undefined);
    }
    setRunning(false);
    onChanged(last);
    if (!missed && !(auto && pending.length < rows.length)) {
      toast(t(`Đã tải lên ${pending.length} tệp`, pending.length === 1 ? "Uploaded 1 file" : `Uploaded ${pending.length} files`));
      onClose();
    }
  };
  const began = useRef(false);
  useEffect(() => {
    if (!auto || began.current) return;
    began.current = true;
    if (pending.length) void send();
  });

  return (
    <Dialog
      dirty={false}
      title={t("Tải tệp lên", "Upload files")}
      onClose={() => { if (!running) onClose(); }}
      className="!w-[640px]"
    >
      <ErrorMessage error={error} />
      {!auto && (
        <>
          <FolderPicker label={t("Lưu vào thư mục", "Save in folder")} folders={folders} value={parent} disabled={locked} onChange={setParent} />
          {below === null ? (
            <Button small variant="quiet" className="self-start" disabled={locked} onClick={() => setBelow("")}>
              <Icon name="directoryPlus" size={14} />{t("Tạo thư mục mới tại đây", "New folder here")}
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <input
                autoFocus
                className="input min-w-0 flex-1"
                maxLength={200}
                aria-label={t("Tên thư mục mới", "New folder name")}
                placeholder={t("Tên thư mục mới", "New folder name")}
                value={below}
                disabled={locked}
                onChange={(e) => setBelow(e.target.value)}
              />
              <Button small disabled={locked} onClick={() => setBelow(null)}>{t("Bỏ", "Remove")}</Button>
            </div>
          )}
          {!locked && (
            <label
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); void droppedItems(e.dataTransfer).then(add, setError); }}
              className={`flex cursor-pointer items-center gap-3 rounded-lg border border-dashed p-3.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${dragging ? "border-accent bg-accent/8" : "border-border-strong bg-subtle/40 hover:bg-subtle"}`}
            >
              <input
                type="file"
                multiple
                className="sr-only"
                aria-label={t("Tệp tải lên", "Files to upload")}
                onChange={(e) => {
                  const items = pickedItems(e.target.files ?? []);
                  e.target.value = "";
                  add(items);
                }}
              />
              <Icon name="upload" size={18} className="flex-none text-accent" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <b className="text-[13px] font-semibold">{t("Kéo tệp hoặc thư mục vào đây, hoặc bấm để chọn tệp", "Drop files or a folder here, or click to choose files")}</b>
                <small className="text-[12px] text-muted">{t("Mọi loại tệp, mỗi tệp tối đa 25 MB", "Any file type, up to 25 MB each")}</small>
              </span>
            </label>
          )}
        </>
      )}
      {rows.length > 0 && (
        <ul aria-label={t("Tệp sẽ tải lên", "Files to send")} className="max-h-[34dvh] min-h-[56px] divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {rows.map(({ item, state }, i) => {
            const skip = state === "done" ? "" : skipReason(item);
            return (
              <li key={`${item.folder}/${item.file.name}`} className="flex items-center gap-2.5 px-3 py-1.5">
                <Icon name="file" size={15} className="flex-none text-muted" />
                <div className="min-w-0 flex-1">
                  <div className={`text-[13px] [overflow-wrap:anywhere] ${skip ? "text-muted" : "text-text"}`}>{item.file.name}</div>
                  <div className="text-[11.5px] text-muted [overflow-wrap:anywhere]">
                    {item.folder && `${folderParts(item.folder).join(" / ")} · `}{fileSize(item.file.size)}
                  </div>
                  {typeof state === "object" && <div className="text-[12px] text-error">{state.error}</div>}
                </div>
                <span className={`flex-none text-[12px] ${state === "done" ? "text-ok" : skip ? "text-warn" : "text-muted"}`}>
                  {state === "done" ? <Icon name="circleCheck" size={15} /> : state === "sending" ? t("Đang tải…", "Uploading…")
                    : skip ? `${t("Bỏ qua", "Skipped")}: ${skip}` : typeof state === "object" ? t("Lỗi", "Failed") : ""}
                </span>
                {!running && state !== "done" && (
                  <Button small variant="quiet" className="!px-1.5" aria-label={t(`Bỏ ${item.file.name}`, `Remove ${item.file.name}`)} onClick={() => setRows((now) => now.filter((_, at) => at !== i))}>
                    <Icon name="close" size={13} />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!auto && fresh && <RestrictField checked={isRestricted} disabled={locked} onChange={setRestricted} />}
      <div className="form-actions flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto min-w-0 text-[12.5px] text-muted [overflow-wrap:anywhere]" role="status">
          {nowhere ? t("Hãy chọn một thư mục", "Choose a folder")
            : running || done || failed ? t(`Đã tải ${done}/${done + pending.length}`, `Uploaded ${done} of ${done + pending.length}`)
              : rows.length ? t(`${pending.length} tệp vào ${folderNames(base, t).join(" / ") || "ngoài cùng"}`, `${pending.length} ${pending.length === 1 ? "file" : "files"} to ${folderNames(base, t).join(" / ") || "the top level"}`) : ""}
        </span>
        <Button disabled={running} onClick={onClose}>{done || !pending.length && auto ? t("Đóng", "Close") : t("Hủy", "Cancel")}</Button>
        {(!auto || pending.length > 0) && (
          <Button variant="primary" disabled={running || !pending.length || nowhere} onClick={() => void send()}>
            <Icon name="upload" size={14} />
            {running ? t("Đang tải lên…", "Uploading…") : failed ? t("Thử lại tệp lỗi", "Retry failed") : t("Tải lên", "Upload")}
          </Button>
        )}
      </div>
    </Dialog>
  );
}

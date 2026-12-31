import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { api, upload } from "../api/client";
import type { ProjectDocDetail, ProjectDocRow } from "../api/types";
import { DOC_CATEGORIES, MAX_FILE_BYTES, type DocFolder, type UploadItem, allFolders, docParts, droppedItems, folderName, folderNames, folderParts, joinPath, pathFits, pickedItems } from "../lib/docFolders";
import { fileSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { toast } from "./toast";
import { Button, Dialog, ErrorMessage } from "./ui";

export const FolderIcon = ({ open }: { open?: boolean }) => (
  <Icon name={open ? "directoryOpen" : "directory"} size={16} className="flex-none !text-current" />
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

export function FolderPicker({ folders, value, onChange, disabled, label, without, top = true, action, draft, className = "max-h-[210px]" }: {
  folders: DocFolder[];
  value: string;
  onChange: (path: string) => void;
  disabled?: boolean;
  label: string;
  /** A folder cannot go into itself. */
  without?: string;
  /** Whether the place above all folders can be chosen. */
  top?: boolean;
  /** Shown beside the label. */
  action?: ReactNode;
  /** A folder being named, shown inside the chosen one. */
  draft?: ReactNode;
  className?: string;
}) {
  const t = useT();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const drafting = !!draft;
  useEffect(() => {
    list.current?.querySelector("input:checked")?.closest("label")?.scrollIntoView?.({ block: "nearest" });
  }, [drafting]);
  const indent = (depth: number) => ({ paddingLeft: 8 + Math.max(0, depth) * 16 });
  const rows = [...(top ? [[]] : []), ...choices(folders)].filter((parts) => {
    const path = parts.join("/");
    return !without || (path !== without && !path.startsWith(`${without}/`));
  });
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-[13px] font-semibold" id={id}>{label}</span>
        {action}
      </div>
      <div ref={list} role="radiogroup" aria-labelledby={id} className={`overflow-y-auto rounded-lg border border-border p-1 ${className}`}>
        {rows.map((parts) => {
          const path = parts.join("/");
          return (
            <Fragment key={path}>
              <label
                style={indent(parts.length - 1)}
                className="relative flex cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-[13px] hover:bg-subtle has-[:checked]:bg-accent-soft has-[:checked]:font-semibold has-[:checked]:text-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent"
              >
                <input type="radio" name={id} className="sr-only" value={path} checked={value === path} disabled={disabled} onChange={() => onChange(path)} />
                {parts.length ? <FolderIcon open={value === path} /> : <Icon name="home" size={15} className="flex-none !text-current" />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{folderName(parts, t)}</span>
              </label>
              {draft && value === path && <div style={indent(parts.length)} className="flex items-center gap-2 py-1 pr-1">{draft}</div>}
            </Fragment>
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
  // A file has to be in a folder. Only whole folders can go to the top level.
  const top = rows.length > 0 && rows.every(({ item }) => item.folder);
  const pending = rows.filter(({ item, state }) => state !== "done" && !skipReason(item));
  const done = rows.filter(({ state }) => state === "done").length;
  const failed = rows.some(({ state }) => typeof state === "object");
  const locked = running || done > 0;
  const known = new Set(choices(folders).map((parts) => parts.join("/")));
  const fresh = pending.some(({ item }) => target(item).length && !known.has(target(item).join("/")));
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

  const input = (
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
  );
  const list = (
    <ul aria-label={t("Tệp sẽ tải lên", "Files to send")} className="m-0 min-h-0 flex-1 list-none divide-y divide-border overflow-y-auto p-0">
      {rows.map(({ item, state }, i) => {
        const skip = state === "done" ? "" : skipReason(item);
        return (
          <li key={`${item.folder}/${item.file.name}`} className="flex items-center gap-2.5 px-3 py-2">
            <Icon name="file" size={16} className="flex-none text-muted" />
            <div className="min-w-0 flex-1">
              <div className={`text-[13px] [overflow-wrap:anywhere] ${skip ? "text-muted" : "text-text"}`}>{item.file.name}</div>
              <div className="text-[11.5px] text-muted [overflow-wrap:anywhere]">
                {item.folder && `${folderParts(item.folder).join(" / ")} · `}{fileSize(item.file.size)}
                {skip && <span className="text-warn"> · {t("Bỏ qua", "Skipped")}: {skip}</span>}
              </div>
              {typeof state === "object" && <div className="text-[12px] text-error">{state.error}</div>}
            </div>
            {state === "done" ? <Icon name="circleCheck" size={16} className="flex-none !text-ok" />
              : state === "sending" ? <span className="flex-none text-[12px] text-muted">{t("Đang tải…", "Uploading…")}</span>
                : !running && (
                  <Button small variant="quiet" className="flex-none !px-1.5" aria-label={t(`Bỏ ${item.file.name}`, `Remove ${item.file.name}`)} onClick={() => setRows((now) => now.filter((_, at) => at !== i))}>
                    <Icon name="close" size={13} />
                  </Button>
                )}
          </li>
        );
      })}
    </ul>
  );
  const place = folderNames(base, t).join(" / ") || t("ngoài cùng", "the top level");

  return (
    <Dialog
      dirty={false}
      title={t("Tải tệp lên", "Upload files")}
      onClose={() => { if (!running) onClose(); }}
      className={auto ? "!w-[560px]" : "!w-[860px]"}
    >
      <ErrorMessage error={error} />
      {auto ? <div className="flex max-h-[46dvh] flex-col rounded-lg border border-border">{list}</div> : (
        <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-h-7 items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">{t("Tệp", "Files")}{rows.length > 0 && <span className="ml-1.5 font-normal text-muted">{rows.length}</span>}</span>
              {rows.length > 0 && !locked && (
                <label className="btn btn--small btn--quiet relative cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
                  {input}
                  <Icon name="plus" size={13} />{t("Thêm tệp", "Add files")}
                </label>
              )}
            </div>
            <div
              onDragOver={(e) => { if (!locked) { e.preventDefault(); setDragging(true); } }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); if (!locked) void droppedItems(e.dataTransfer).then(add, setError); }}
              className={`flex h-[150px] flex-col md:h-[clamp(150px,38dvh,320px)] overflow-hidden rounded-lg border ${dragging ? "border-accent bg-accent/8" : "border-border"} ${rows.length ? "" : "border-dashed !border-border-strong"}`}
            >
              {rows.length ? list : (
                <label className="relative flex flex-1 cursor-pointer flex-col items-center justify-center gap-2 p-4 text-center hover:bg-subtle/60 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent">
                  {input}
                  <Icon name="upload" size={24} className="text-accent" />
                  <b className="text-[13.5px] font-semibold">{t("Kéo tệp hoặc thư mục vào đây", "Drop files or a folder here")}</b>
                  <span className="text-[12.5px] text-muted">{t("hoặc bấm để chọn tệp", "or click to choose files")}</span>
                  <span className="text-[12px] text-muted">{t("Mọi loại tệp, mỗi tệp tối đa 25 MB", "Any file type, up to 25 MB each")}</span>
                </label>
              )}
            </div>
          </div>
          <FolderPicker
            label={t("Lưu vào thư mục", "Save in folder")}
            folders={folders}
            value={parent}
            top={top}
            disabled={locked}
            onChange={setParent}
            className="h-[210px] md:h-[clamp(150px,38dvh,320px)]"
            action={below === null && !locked && (
              <Button small variant="quiet" onClick={() => setBelow("")}>
                <Icon name="directoryPlus" size={14} />{t("Thư mục mới", "New folder")}
              </Button>
            )}
            draft={below !== null && (
              <>
                <FolderIcon />
                <input
                  autoFocus
                  className="input !h-8 min-w-0 flex-1 !text-[13px]"
                  maxLength={200}
                  aria-label={t("Tên thư mục mới", "New folder name")}
                  placeholder={t("Tên thư mục mới", "New folder name")}
                  value={below}
                  disabled={locked}
                  onChange={(e) => setBelow(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    setBelow(null);
                  }}
                />
                {!locked && (
                  <Button small variant="quiet" className="flex-none !px-1.5" aria-label={t("Bỏ thư mục mới", "Cancel new folder")} onClick={() => setBelow(null)}>
                    <Icon name="close" size={13} />
                  </Button>
                )}
              </>
            )}
          />
        </div>
      )}
      {!auto && fresh && !nowhere && <RestrictField checked={isRestricted} disabled={locked} onChange={setRestricted} />}
      <div className="form-actions flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto min-w-0 text-[12.5px] text-muted [overflow-wrap:anywhere]" role="status">
          {!rows.length ? "" : nowhere ? t("Hãy chọn thư mục để lưu", "Choose a folder to save in")
            : running || done || failed ? t(`Đã tải ${done}/${done + pending.length}`, `Uploaded ${done} of ${done + pending.length}`)
              : t(`${pending.length} tệp vào ${place}`, `${pending.length} ${pending.length === 1 ? "file" : "files"} to ${place}`)}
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

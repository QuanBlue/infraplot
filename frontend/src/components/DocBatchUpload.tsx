import { useState } from "react";
import { api, upload } from "../api/client";
import type { ProjectDocDetail, ProjectDocRow } from "../api/types";
import { MAX_FILE_BYTES, MAX_FOLDER_CHARS, type UploadItem, folderParts } from "../lib/docFolders";
import { fileSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icon";
import { toast } from "./toast";
import { Button, Dialog } from "./ui";

type State = "waiting" | "sending" | "done" | { error: string };

/** Uploads many files at once. Every file becomes its own document, in the folder it came from. */
export function DocBatchUpload({ projectId, items, docs, folders, folderLabel, onClose, onChanged }: {
  projectId: string;
  items: UploadItem[];
  docs: ProjectDocRow[];
  folders: string[];
  folderLabel: (path: string) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const rooted = items.every((item) => item.folder);
  const [parent, setParent] = useState(rooted ? "" : folders[0] ?? "other");
  const [restricted, setRestricted] = useState(false);
  const [states, setStates] = useState<State[]>(() => items.map(() => "waiting"));
  const [running, setRunning] = useState(false);
  // Documents that were already here, so the ones this upload adds are not mistaken for duplicates.
  const [present] = useState(() => new Set(docs.map((doc) => `${folderParts(doc.category).join("/")}\n${doc.title}`)));

  const target = (item: UploadItem) => folderParts(`${parent}/${item.folder}`).join("/");
  const skipReason = (item: UploadItem) =>
    item.file.size > MAX_FILE_BYTES ? t("Quá 25 MB", "Over 25 MB")
      : item.file.size === 0 ? t("Tệp rỗng", "Empty file")
        : item.file.name.length > 200 || target(item).length > MAX_FOLDER_CHARS ? t("Tên hoặc đường dẫn quá dài", "Name or path too long")
          : present.has(`${target(item)}\n${item.file.name}`) ? t("Đã có sẵn", "Already here") : "";
  const pending = items.filter((item, i) => states[i] !== "done" && !skipReason(item)).length;
  const done = states.filter((state) => state === "done").length;
  const failed = states.filter((state) => typeof state === "object").length;

  const start = async () => {
    setRunning(true);
    let missed = 0;
    for (const [i, item] of items.entries()) {
      if (states[i] === "done" || skipReason(item)) continue;
      const mark = (state: State) => setStates((before) => before.map((old, at) => at === i ? state : old));
      mark("sending");
      try {
        const created = await api<ProjectDocDetail>("POST", `/projects/${projectId}/docs`, {
          title: item.file.name, category: target(item), tags: [], kind: "file", content: "", status: "published",
          pinned: false, restricted, summary: t("Tạo mới tài liệu", "Initial version"),
        });
        try {
          await upload(`/docs/${created.doc.id}/files?name=${encodeURIComponent(item.file.name)}`, item.file);
        } catch (failure) {
          await api("DELETE", `/docs/${created.doc.id}`).catch(() => undefined);
          throw failure;
        }
        mark("done");
      } catch (failure) {
        missed++;
        mark({ error: failure instanceof Error ? failure.message : String(failure) });
      }
    }
    setRunning(false);
    onChanged();
    if (!missed) {
      toast(t("Đã tải lên xong", "Upload finished"));
      onClose();
    }
  };

  return (
    <Dialog
      dirty={false}
      title={t(`Tải lên ${items.length} tệp`, `Upload ${items.length} files`)}
      onClose={() => { if (!running) onClose(); }}
      className="!w-[720px]"
    >
      <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
        <div className="form-field">
          <label htmlFor="batch-folder">{t("Đặt vào thư mục", "Put into folder")}</label>
          <Dropdown
            id="batch-folder"
            value={parent}
            disabled={running || done > 0}
            options={[
              ...(rooted ? [{ value: "", label: t("Ngoài cùng, giữ tên thư mục gốc", "Top level, keep the folder name") }] : []),
              ...folders.map((value) => ({ value, label: folderLabel(value) })),
            ]}
            onChange={setParent}
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2 pb-2 text-[13px]">
          <input type="checkbox" className="checkbox" checked={restricted} disabled={running || done > 0} onChange={(e) => setRestricted(e.target.checked)} />
          <Icon name="lock" size={13} />{t("Chỉ Admin, Owner và BO xem được", "Only Admin, Owner and BO can view")}
        </label>
      </div>
      <ul className="max-h-[46dvh] min-h-0 divide-y divide-border overflow-y-auto rounded-lg border border-border">
        {items.map((item, i) => {
          const state = states[i] ?? "waiting";
          const skip = state === "done" ? "" : skipReason(item);
          return (
            <li key={`${item.folder}/${item.file.name}:${i}`} className="flex items-center gap-3 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <div className={`text-[13px] [overflow-wrap:anywhere] ${skip ? "text-muted" : "text-text"}`}>{item.file.name}</div>
                <div className="text-[11.5px] text-muted [overflow-wrap:anywhere]">{folderLabel(target(item))} · {fileSize(item.file.size)}</div>
                {typeof state === "object" && <div className="text-[12px] text-error">{state.error}</div>}
              </div>
              <span className={`flex-none text-[12px] ${state === "done" ? "text-ok" : skip ? "text-warn" : "text-muted"}`}>
                {state === "done" ? <Icon name="circleCheck" size={15} /> : state === "sending" ? t("Đang tải…", "Uploading…")
                  : skip ? `${t("Bỏ qua", "Skipped")}: ${skip}` : typeof state === "object" ? t("Lỗi", "Failed") : ""}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="form-actions flex items-center justify-end gap-2">
        <span className="mr-auto text-[12.5px] text-muted" role="status">
          {running || done || failed ? t(`Đã tải ${done}/${done + pending}`, `Uploaded ${done} of ${done + pending}`) : t(`${pending} tệp sẽ được tải lên`, `${pending} files will be uploaded`)}
        </span>
        <Button disabled={running} onClick={onClose}>{done ? t("Đóng", "Close") : t("Hủy", "Cancel")}</Button>
        <Button variant="primary" disabled={running || !pending} onClick={() => void start()}>
          <Icon name="upload" size={14} />
          {running ? t("Đang tải lên…", "Uploading…") : failed ? t("Thử lại tệp lỗi", "Retry failed") : t("Tải lên", "Upload")}
        </Button>
      </div>
    </Dialog>
  );
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, download, replaceFile } from "../api/client";
import type { ProjectDocDetail, ProjectDocFile, ProjectDocFileVersion } from "../api/types";
import { type DocxFile, editableParagraphs, editedText, openDocx, setParagraphText } from "../lib/docx";
import { MAX_FILE_BYTES } from "../lib/docFolders";
import { ago, dateTime, fileSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { MarkdownView } from "../lib/markdown";
import { type XlsxFile, type XlsxSheet, cellKey, columnName, openXlsx } from "../lib/workbook";
import { Icon, type IconName } from "./Icon";
import { toast } from "./toast";
import { Button, Dialog, Empty, ErrorMessage, Loading, useUnsavedGuard } from "./ui";

type FileView = "word" | "excel" | "pdf" | "image" | "markdown" | "text" | "none";

/** Longer text would freeze the page. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

function fileView(file: ProjectDocFile): FileView {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (file.mime === "application/octet-stream") return "none";
  if (extension === "docx") return "word";
  if (extension === "xlsx") return "excel";
  if (file.mime === "application/pdf") return "pdf";
  if (file.mime.startsWith("image/")) return "image";
  if (extension === "md") return "markdown";
  return extension === "pptx" || file.size > MAX_TEXT_BYTES ? "none" : "text";
}

const FILE_ICONS: Record<FileView, IconName> = {
  word: "docs", excel: "report", pdf: "docs", image: "camera", markdown: "docs", text: "terminal", none: "docs",
};
export const fileIcon = (file: ProjectDocFile) => FILE_ICONS[fileView(file)];

type ViewerProps = {
  data: ArrayBuffer;
  editing: boolean;
  onDirty: () => void;
  /** The open editor puts its "give me the new contents" function here. */
  output: RefObject<(() => Promise<BlobPart>) | null>;
};

function Unreadable() {
  const t = useT();
  return (
    <div className="p-8">
      <Empty title={t("Không đọc được tệp này", "This file could not be read")}>
        {t("Hãy tải tệp xuống để mở bằng ứng dụng khác.", "Download it to open it in another app.")}
      </Empty>
    </div>
  );
}

const WORD_STYLES = `
:host { all: initial; display: block; font-family: Calibri, Carlito, Arial, sans-serif; font-size: 11pt; }
.docx-wrapper { background: transparent !important; padding: 20px !important; min-width: min-content; }
.docx-wrapper > section.docx { box-shadow: 0 0 0 1px rgb(0 0 0 / .12), 0 2px 8px rgb(0 0 0 / .08) !important; margin-bottom: 20px !important; }
.narrow .docx-wrapper { padding: 0 !important; min-width: 0; }
.narrow .docx-wrapper > section.docx { width: 100% !important; padding: 20px 16px !important; }
.narrow table { display: block; max-width: 100%; overflow-x: auto; }
.narrow section div, .narrow section img { max-width: 100% !important; height: auto !important; }
.narrow section > header, .narrow section > footer { margin: 0 !important; min-height: 0 !important; }
img { max-width: 100%; }
p[contenteditable] { outline: 1px dashed rgb(99 102 241 / .35); outline-offset: 1px; cursor: text; }
p[contenteditable]:hover { background: rgb(99 102 241 / .07); }
p[contenteditable]:focus { outline: 2px solid rgb(99 102 241); background: rgb(99 102 241 / .07); }
`;

function WordView({ data: latest, editing, onDirty, output }: ViewerProps) {
  // After a save the page already shows the new contents, so it is not drawn again.
  const [data] = useState(latest);
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<{ file: DocxFile; root: HTMLElement } | null>(null);
  const [failed, setFailed] = useState(false);

  // The document brings its own styles, so it is drawn apart from the page's.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let current = true;
    void (async () => {
      try {
        const [{ renderAsync }, file] = await Promise.all([import("docx-preview"), openDocx(data)]);
        const root = document.createElement("div");
        const styles = document.createElement("div");
        const narrow = el.clientWidth < 700;
        root.className = narrow ? "narrow" : "";
        await renderAsync(await file.marked(), root, styles, {
          // Embedded web pages and fonts are left out: the first could run scripts.
          renderAltChunks: false, ignoreFonts: true, ignoreWidth: narrow, ignoreHeight: true,
        });
        if (!current) return;
        root.querySelectorAll("a").forEach((link) => {
          const href = link.getAttribute("href") ?? "";
          if (/^(https?:|mailto:)/i.test(href)) {
            link.target = "_blank";
            link.rel = "noopener noreferrer";
          } else link.removeAttribute("href");
        });
        const extra = document.createElement("style");
        extra.textContent = WORD_STYLES;
        const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
        shadow.replaceChildren(styles, extra, root);
        setOpened({ file, root });
      } catch {
        if (current) setFailed(true);
      }
    })();
    return () => { current = false; };
  }, [data]);

  useEffect(() => {
    if (!editing || !opened) return;
    const { file, root } = opened;
    const paragraphs = editableParagraphs(root, file);
    const touched = new Set<HTMLElement>();
    for (const shown of paragraphs.keys()) shown.setAttribute("contenteditable", "plaintext-only");
    const target = (event: Event) =>
      (event.composedPath()[0] as Node | undefined)?.parentElement?.closest<HTMLElement>("p[contenteditable]")
      ?? (event.target as HTMLElement).closest<HTMLElement>("p[contenteditable]");
    const input = (event: Event) => {
      const shown = target(event);
      if (!shown) return;
      touched.add(shown);
      // React puts off updates from inside a shadow root, so an Escape right after typing would lose the edit.
      flushSync(onDirty);
    };
    const keydown = (event: KeyboardEvent) => {
      // One paragraph stays one paragraph.
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    };
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain").replace(/\s*[\r\n]+\s*/g, " ") ?? "";
      if (text) document.execCommand("insertText", false, text);
    };
    const stop = (event: Event) => event.preventDefault();
    root.addEventListener("input", input);
    root.addEventListener("keydown", keydown);
    root.addEventListener("paste", paste);
    root.addEventListener("drop", stop);
    root.addEventListener("click", stop);
    output.current = async () => {
      for (const shown of touched) {
        const entry = paragraphs.get(shown);
        if (entry) setParagraphText(entry.source, editedText(shown, entry.before));
      }
      return (await file.bytes()) as BlobPart;
    };
    return () => {
      output.current = null;
      for (const shown of paragraphs.keys()) shown.removeAttribute("contenteditable");
      root.removeEventListener("input", input);
      root.removeEventListener("keydown", keydown);
      root.removeEventListener("paste", paste);
      root.removeEventListener("drop", stop);
      root.removeEventListener("click", stop);
    };
  }, [editing, opened, onDirty, output]);

  if (failed) return <Unreadable />;
  return (
    <>
      {!opened && <div className="p-6"><Loading /><p className="mt-2 text-center text-[12.5px] text-muted">{t("Đang mở tài liệu…", "Opening the document…")}</p></div>}
      <div ref={host} />
    </>
  );
}

const MAX_ROWS = 1000;
const MAX_COLUMNS = 60;

function SheetTable({ sheet, edits, editing, onEdit }: {
  sheet: XlsxSheet; edits: Map<string, string> | undefined; editing: boolean; onEdit: (key: string, text: string) => void;
}) {
  const t = useT();
  const [active, setActive] = useState<string | null>(null);
  const range = (count: number, hidden: Set<number>) => Array.from({ length: count }, (_, i) => i + 1).filter((n) => !hidden.has(n));
  const rows = range(Math.min(sheet.rows + (editing ? 5 : 0), MAX_ROWS), sheet.hiddenRows);
  const columns = range(Math.min(Math.max(sheet.columns, 1) + (editing ? 1 : 0), MAX_COLUMNS), sheet.hiddenColumns);
  const reasons = {
    formula: t("Ô công thức, hãy sửa bằng Excel", "Formula cell, edit it in Excel"),
    date: t("Ô ngày giờ, hãy sửa bằng Excel", "Date cell, edit it in Excel"),
    header: t("Tiêu đề bảng, hãy sửa bằng Excel", "Table heading, edit it in Excel"),
    value: t("Ô này hãy sửa bằng Excel", "Edit this cell in Excel"),
  };
  const heading = "sticky z-10 border-r border-b border-neutral-300 bg-neutral-100 px-1.5 py-0.5 text-center text-[11px] font-medium text-neutral-500";
  return (
    <table className="border-separate border-spacing-0 bg-white text-[12.5px] text-neutral-900">
      <thead>
        <tr>
          <th className={`${heading} left-0 top-0 !z-20`} />
          {columns.map((column) => (
            <th key={column} scope="col" className={`${heading} top-0`} style={{ minWidth: Math.min(Math.max((sheet.widths.get(column) ?? 9) * 7, 40), 420) }}>
              {columnName(column)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row}>
            <th scope="row" className={`${heading} left-0`}>{row}</th>
            {columns.map((column) => {
              const key = cellKey(row, column);
              if (sheet.covered.has(key)) return null;
              const cell = sheet.cells.get(key);
              const span = sheet.spans.get(key);
              const changed = edits?.get(key);
              const raw = changed ?? cell?.raw ?? "";
              const can = editing && !cell?.locked;
              return (
                <td
                  key={column}
                  rowSpan={span?.rows}
                  colSpan={span?.columns}
                  title={editing && cell?.locked ? reasons[cell.locked] : undefined}
                  className={`max-w-[420px] border-r border-b border-neutral-200 p-0 align-top ${changed !== undefined ? "bg-amber-100" : editing && cell?.locked ? "bg-neutral-100 text-neutral-500" : ""}`}
                >
                  {can && active === key ? (
                    <textarea
                      autoFocus
                      aria-label={`${columnName(column)}${row}`}
                      rows={Math.max(1, raw.split("\n").length)}
                      className="block w-full min-w-[120px] resize-none border-0 bg-indigo-50 px-1.5 py-1 text-[12.5px] outline-2 -outline-offset-2 outline-indigo-500"
                      defaultValue={raw}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => onEdit(key, e.currentTarget.value)}
                      onBlur={() => setActive(null)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey && !e.altKey)) {
                          e.preventDefault();
                          setActive(null);
                        }
                      }}
                    />
                  ) : (
                    <div
                      role={can ? "button" : undefined}
                      tabIndex={can ? 0 : undefined}
                      aria-label={can ? `${columnName(column)}${row} ${raw}` : undefined}
                      onClick={can ? () => setActive(key) : undefined}
                      onFocus={can ? () => setActive(key) : undefined}
                      className={`min-h-[26px] whitespace-pre-wrap px-1.5 py-1 [overflow-wrap:anywhere] ${cell?.bold ? "font-semibold" : ""} ${cell?.numeric && changed === undefined ? "text-right tabular-nums" : ""} ${can ? "cursor-text hover:bg-indigo-50" : ""}`}
                    >
                      {changed ?? cell?.text}
                    </div>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ExcelView({ data, editing, onDirty, output }: ViewerProps) {
  const t = useT();
  const [file, setFile] = useState<XlsxFile | null>(null);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const [edits, setEdits] = useState(new Map<number, Map<string, string>>());

  useEffect(() => {
    let current = true;
    openXlsx(data).then((next) => {
      if (!current) return;
      setFile(next);
      setEdits(new Map());
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [data]);
  useEffect(() => {
    if (!editing || !file) return;
    output.current = async () => (await file.bytes(edits)) as BlobPart;
    return () => { output.current = null; };
  }, [editing, file, edits, output]);

  if (failed) return <Unreadable />;
  const sheet = file?.sheets[index];
  if (!file || !sheet) return <div className="p-6"><Loading /></div>;
  const cut = sheet.rows > MAX_ROWS || sheet.columns > MAX_COLUMNS;
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <SheetTable
          key={index}
          sheet={sheet}
          edits={edits.get(index)}
          editing={editing}
          onEdit={(key, text) => {
            setEdits((before) => new Map(before).set(index, new Map(before.get(index)).set(key, text)));
            onDirty();
          }}
        />
      </div>
      {(cut || (editing && file.hasFormulas)) && (
        <p className="flex-none border-t border-border bg-subtle px-3 py-1.5 text-[12px] text-muted">
          {cut && t(`Chỉ hiện ${MAX_ROWS} dòng và ${MAX_COLUMNS} cột đầu. Tải tệp xuống để xem đủ. `, `Showing the first ${MAX_ROWS} rows and ${MAX_COLUMNS} columns. Download the file for the rest. `)}
          {editing && file.hasFormulas && t("Ô công thức sẽ tính lại khi mở tệp bằng Excel.", "Formula cells are recalculated when the file is opened in Excel.")}
        </p>
      )}
      {file.sheets.length > 1 && (
        <div className="flex flex-none gap-1 overflow-x-auto border-t border-border bg-subtle px-2 py-1.5" role="group" aria-label={t("Trang tính", "Sheets")}>
          {file.sheets.map((item, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
              className={`flex-none cursor-pointer rounded-md border px-2.5 py-1 text-[12px] ${i === index ? "border-border bg-surface font-semibold text-text" : "border-transparent bg-transparent text-muted hover:text-text"}`}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TextView({ data, editing, onDirty, output, markdown }: ViewerProps & { markdown: boolean }) {
  const t = useT();
  const original = useMemo(() => new TextDecoder("utf-8", { ignoreBOM: true }).decode(data), [data]);
  const [text, setText] = useState(() => original.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"));
  useEffect(() => {
    if (!editing) return;
    output.current = async () =>
      (original.startsWith("\uFEFF") ? "\uFEFF" : "") + (original.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text);
    return () => { output.current = null; };
  }, [editing, original, text, output]);
  const shown = markdown
    ? <div className="min-w-0 overflow-auto bg-surface p-4"><MarkdownView content={text} /></div>
    : <pre className="mono m-0 overflow-auto whitespace-pre-wrap bg-surface p-4 text-[12.5px] leading-relaxed [overflow-wrap:anywhere]">{text}</pre>;
  if (!editing) return shown;
  return (
    <div className={`grid h-full ${markdown ? "divide-border max-md:divide-y md:grid-cols-2 md:divide-x" : ""}`}>
      <textarea
        autoFocus
        spellCheck={false}
        aria-label={t("Nội dung tệp", "File contents")}
        className="mono size-full min-w-0 resize-none border-0 bg-surface p-4 text-[12.5px] leading-relaxed outline-none"
        value={text}
        onChange={(e) => { setText(e.target.value); onDirty(); }}
      />
      {markdown && shown}
    </div>
  );
}

function VersionsDialog({ file, canEdit, busy, onRestore, onClose }: {
  file: ProjectDocFile; canEdit: boolean; busy: boolean; onRestore: (version: number) => void; onClose: () => void;
}) {
  const t = useT();
  const versions = useQuery({
    queryKey: ["doc-file-versions", file.id, file.version],
    queryFn: () => api<ProjectDocFileVersion[]>("GET", `/doc-files/${file.id}/versions`),
  });
  return (
    <Dialog dirty={false} title={t("Các bản trước của tệp", "Earlier versions of this file")} onClose={onClose}>
      <p className="text-[12.5px] text-muted">
        {t("Mỗi lần sửa, bản cũ được giữ lại, tối đa 5 bản gần nhất.", "Each edit keeps the contents it replaces, up to the last 5.")}
      </p>
      <ErrorMessage error={versions.error} />
      {versions.isPending ? <Loading /> : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {versions.data?.map((item) => (
            <li key={item.version} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[13px] font-medium">{t("Bản", "Version")} {item.version}</div>
                <div className="text-[12px] text-muted [overflow-wrap:anywhere]">{dateTime(item.created_at)} · {item.uploaded_by} · {fileSize(item.size)}</div>
              </div>
              <div className="flex gap-1.5">
                <a className="btn btn--small" href={`/api/v1/doc-files/${file.id}?version=${item.version}`} download={file.name}>
                  <Icon name="download" size={13} />{t("Tải", "Download")}
                </a>
                {canEdit && (
                  <Button small disabled={busy} onClick={() => onRestore(item.version)}>
                    <Icon name="restore" size={13} />{t("Dùng lại bản này", "Restore")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** The files of a document. One is downloaded and shown only when the reader asks for it. */
export function DocFiles({ docId, files, canEdit, single, uploading, onUpload, onDelete, leave }: {
  docId: string;
  files: ProjectDocFile[];
  canEdit: boolean;
  /** An uploaded document is one file: it can be replaced, not added to. */
  single: boolean;
  uploading: boolean;
  onUpload: (file: File) => void;
  onDelete: (file: ProjectDocFile) => void;
  /** Lets the page around ask before it closes an unsaved edit. */
  leave: RefObject<((action: () => void) => void) | null>;
}) {
  const t = useT();
  const client = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);
  // The file as it was when the edit began, so a newer version never replaces an unfinished edit.
  const [draft, setDraft] = useState<ProjectDocFile | null>(null);
  const editing = !!draft;
  /** A save of our own keeps the open view: its scroll position and, for Word, the drawn page. */
  const [kept, setKept] = useState<{ id: string; from: number; to: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [round, setRound] = useState(0);
  const [saving, setSaving] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [versionsOf, setVersionsOf] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const picker = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<ProjectDocFile | null>(null);
  const output = useRef<(() => Promise<BlobPart>) | null>(null);
  const markDirty = useRef(() => setDirty(true)).current;

  const file = draft ?? files.find((item) => item.id === chosen);
  const drawn = file && kept?.id === file.id && kept.to === file.version ? kept.from : file?.version ?? 0;
  const view = file ? fileView(file) : "none";
  const needsData = view === "word" || view === "excel" || view === "markdown" || view === "text";
  const contents = useQuery({
    queryKey: ["doc-file", file?.id, file?.version],
    queryFn: () => download(`/doc-files/${file?.id}`),
    enabled: !!file && needsData,
    // A version never changes, so refreshing other data must not download it again.
    staleTime: "static",
  });

  const stopEditing = () => {
    setDraft(null);
    setDirty(false);
    setError(null);
  };
  /** Puts the saved contents on screen without downloading them again. */
  const store = async (target: ProjectDocFile, body: Blob) => {
    const saved = await replaceFile(target.id, target.version, body);
    client.setQueryData(["doc-file", saved.id, saved.version], await body.arrayBuffer());
    client.setQueryData<ProjectDocDetail>(["project-doc-detail", docId], (before) =>
      before && { ...before, files: before.files.map((item) => item.id === saved.id ? saved : item) });
    void client.invalidateQueries({ queryKey: ["project-doc-detail", docId] });
    void client.invalidateQueries({ queryKey: ["project-docs"] });
    return saved;
  };
  const fail = (failure: unknown) =>
    setError(failure instanceof ApiError && failure.code === "stale"
      ? new Error(t(
        "Người khác vừa sửa tệp này. Hãy chép lại phần bạn đã sửa, bấm Hủy rồi tải lại trang.",
        "Someone else has just changed this file. Copy your edits, cancel, then reload the page.",
      ))
      : failure);
  const save = async () => {
    if (!file || !output.current) return false;
    setSaving(true);
    setError(null);
    try {
      const saved = await store(file, new Blob([await output.current()]));
      setKept({ id: file.id, from: drawn, to: saved.version });
      stopEditing();
      toast(t(`Đã lưu "${file.name}"`, `Saved "${file.name}"`));
      return true;
    } catch (failure) {
      fail(failure);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const versioned = files.find((item) => item.id === versionsOf);
  const restore = async (target: ProjectDocFile, version: number) => {
    setSaving(true);
    setError(null);
    try {
      await store(target, new Blob([await download(`/doc-files/${target.id}?version=${version}`)]));
      toast(t(`Đã dùng lại bản ${version}`, `Restored version ${version}`));
    } catch (failure) {
      fail(failure);
    } finally {
      setSaving(false);
      setVersionsOf(null);
    }
  };

  const extensionOf = (name: string) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";
  const replace = async (target: ProjectDocFile, next: File) => {
    if (extensionOf(next.name) !== extensionOf(target.name)) {
      setError(new Error(t(`Bản mới phải cùng loại ${extensionOf(target.name)} với tệp hiện tại.`, `The new version must also be a ${extensionOf(target.name)} file.`)));
      return;
    }
    if (next.size > MAX_FILE_BYTES) {
      setError(new Error(t("Tệp vượt quá giới hạn 25 MB.", "File exceeds the 25 MB limit.")));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await store(target, next);
      toast(t(`Đã thay "${target.name}", bản cũ nằm trong Bản trước`, `Replaced "${target.name}", the old one is under Versions`));
    } catch (failure) {
      fail(failure);
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    stopEditing();
    // Draws the file again from its saved contents.
    setRound((n) => n + 1);
  };
  const { guard, modal } = useUnsavedGuard({ dirty, onSave: save, onDiscard: discard });
  useEffect(() => {
    leave.current = guard;
    return () => { leave.current = null; };
  });
  const choose = (id: string | null) => guard(() => {
    stopEditing();
    setChosen(id);
  });

  const attach = canEdit && (!single || files.length === 0) && (
    <>
      <input
        ref={picker}
        type="file"
        className="hidden"
        aria-label={t("Thêm tệp", "Add file")}
        onChange={(e) => {
          const next = e.target.files?.[0];
          e.target.value = "";
          if (next) onUpload(next);
        }}
      />
      <Button small variant="quiet" disabled={uploading || editing} title={t("Tối đa 25 MB", "Up to 25 MB")} onClick={() => picker.current?.click()}>
        <Icon name="plus" size={13} />
        {uploading ? t("Đang tải lên…", "Uploading…") : t("Thêm tệp", "Add file")}
      </Button>
    </>
  );

  const viewer = { editing, onDirty: markDirty, output };
  const viewKey = `${file?.id}:${drawn}:${round}`;
  return (
    <div className="flex min-w-0 flex-col border-t border-border">
      <input
        ref={replacer}
        type="file"
        className="hidden"
        aria-label={t("Bản mới của tệp", "New version of the file")}
        accept={replacing ? extensionOf(replacing.name) : undefined}
        onChange={(e) => {
          const next = e.target.files?.[0];
          e.target.value = "";
          if (next && replacing) void replace(replacing, next);
        }}
      />
      {!(single && files.length === 1) && (
      <div className="flex items-center justify-between gap-2 px-4 pt-2.5 pb-1">
        <h3 className="text-[13px] font-semibold text-text">
          {t("Tệp", "Files")} <span className="ml-0.5 font-normal text-muted">{files.length}</span>
        </h3>
        {attach}
      </div>
      )}
      {error && !file ? <div className="px-4 pt-3"><ErrorMessage error={error} /></div> : null}
      {files.length === 0 ? (
        <p className="px-4 pb-3 text-[12.5px] text-muted">{t("Chưa có tệp nào.", "No files yet.")}</p>
      ) : (
        <ul className="flex flex-col gap-0.5 p-2">
          {files.map((item) => {
            return (
              <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-2 py-1.5 hover:bg-subtle/70">
                <Icon name={fileIcon(item)} size={16} className="flex-none text-muted" />
                <div className="min-w-0 flex-1 basis-[200px]">
                  <div className="text-[13px] font-medium text-text [overflow-wrap:anywhere]">{item.name}</div>
                  <div className="text-[12px] text-muted [overflow-wrap:anywhere]">{fileSize(item.size)} · {item.uploaded_by} · {ago(item.created_at)}</div>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {fileView(item) !== "none" && (
                    <Button small aria-haspopup="dialog" onClick={() => choose(item.id)}>
                      <Icon name="eye" size={13} />
                      {t("Xem", "View")}
                    </Button>
                  )}
                  <a href={`/api/v1/doc-files/${item.id}`} download={item.name} className="btn btn--small">
                    <Icon name="download" size={13} />
                    {t("Tải", "Download")}
                  </a>
                  {canEdit && (
                    <Button
                      small
                      disabled={saving}
                      title={t("Tải bản mới lên thay tệp này, bản cũ vẫn được giữ", "Upload a new version of this file, the old one is kept")}
                      onClick={() => {
                        flushSync(() => setReplacing(item));
                        replacer.current?.click();
                      }}
                    >
                      <Icon name="upload" size={13} />
                      {t("Thay bản mới", "Replace")}
                    </Button>
                  )}
                  {item.version > 1 && (
                    <Button small onClick={() => setVersionsOf(item.id)}>
                      <Icon name="restore" size={13} />
                      {t("Bản trước", "Versions")}
                    </Button>
                  )}
                  {canEdit && !(single && files.length === 1) && (
                    <Button small variant="quiet" aria-label={t("Xóa tệp", "Delete file")} title={t("Xóa tệp", "Delete file")} onClick={() => onDelete(item)}>
                      <Icon name="trash" size={13} />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {file && (
      <Dialog
        // Unsaved edits are asked about here, where they can also be saved.
        dirty={false}
        title={file.name}
        onClose={() => { if (!saving) choose(null); }}
        className={`[&>div>div:last-child]:!gap-0 [&>div>div:last-child]:!overflow-hidden [&>div>div:last-child]:!p-0 [&>div>div:first-child]:!px-4 [&>div>div:first-child]:!py-3 ${
          fullScreen
            ? "!m-0 !h-dvh !max-h-none !w-screen !max-w-none !rounded-none !border-0"
            : "!h-[92dvh] !max-h-[92dvh] !w-[min(1200px,calc(100vw-24px))] !max-w-none"
        }`}
      >
      <div className="flex min-h-[46px] flex-none flex-wrap items-center justify-between gap-2 px-4 py-2">
        <span className="min-w-0 text-[12px] text-muted [overflow-wrap:anywhere]">
          {editing
            ? view === "word" ? t("Bấm vào đoạn có viền nét đứt để sửa chữ", "Click a dashed paragraph to change its text")
              : view === "excel" ? t("Bấm vào ô để sửa", "Click a cell to edit it")
                : t("Đang sửa nội dung tệp", "Editing the file contents")
            : `${fileSize(file.size)} · ${file.uploaded_by} · ${ago(file.created_at)}`}
        </span>
        <div className="flex flex-none items-center gap-1.5">
          {editing ? (
            <>
              <Button small disabled={saving} onClick={() => dirty ? guard(() => undefined) : stopEditing()}>{t("Hủy", "Cancel")}</Button>
              <Button small variant="primary" disabled={saving || !dirty} onClick={() => void save()}>
                <Icon name="save" size={13} />
                {saving ? t("Đang lưu…", "Saving…") : t("Lưu", "Save")}
              </Button>
            </>
          ) : (
            <>
              {canEdit && needsData && (
                <Button small variant="primary" disabled={!contents.data} onClick={() => setDraft(file)}>
                  <Icon name="edit" size={13} />
                  {t("Sửa nhanh", "Quick edit")}
                </Button>
              )}
              <a href={`/api/v1/doc-files/${file.id}`} download={file.name} className="btn btn--small">
                <Icon name="download" size={13} />
                {t("Tải", "Download")}
              </a>
            </>
          )}
          <Button small aria-pressed={fullScreen} onClick={() => setFullScreen((on) => !on)}>
            <Icon name={fullScreen ? "minimize" : "maximize"} size={13} />
            {fullScreen ? t("Thu nhỏ", "Exit full screen") : t("Toàn màn hình", "Full screen")}
          </Button>
        </div>
      </div>

      {error || contents.error ? <div className="flex-none px-4 pb-3"><ErrorMessage error={error ?? contents.error} /></div> : null}

      <div className={`min-h-0 min-w-0 flex-1 border-t border-border bg-subtle/60 ${view === "excel" ? "overflow-hidden" : "overflow-auto"}`}>
        {view === "pdf" ? (
          <iframe title={file.name} src={`/api/v1/doc-files/${file.id}?inline=true`} className="block size-full border-0" />
        ) : view === "image" ? (
          <div className="grid place-items-center p-4">
            <img src={`/api/v1/doc-files/${file.id}?inline=true`} alt={file.name} className="max-w-full" />
          </div>
        ) : contents.data ? (
          view === "word" ? <WordView key={viewKey} data={contents.data} {...viewer} />
            : view === "excel" ? <ExcelView key={viewKey} data={contents.data} {...viewer} />
              : <TextView key={viewKey} data={contents.data} {...viewer} markdown={view === "markdown"} />
        ) : contents.error ? null : <div className="p-6"><Loading /></div>}
      </div>
      </Dialog>
      )}

      {modal}
      {versioned && (
        <VersionsDialog file={versioned} canEdit={canEdit} busy={saving} onRestore={(version) => void restore(versioned, version)} onClose={() => setVersionsOf(null)} />
      )}
    </div>
  );
}

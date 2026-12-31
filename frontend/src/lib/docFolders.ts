import type { ProjectDocDetail, ProjectDocRow } from "../api/types";
import { api, download, saveFile } from "../api/client";

/** A folder of documents. The server keeps one as a document: `category` is the path above it, `title` its name. */
export type DocFolder = {
  key: string;
  parts: string[];
  /** Missing when the folder only holds other folders. */
  doc: ProjectDocRow | null;
  folders: DocFolder[];
  /** Files inside, at any depth. */
  count: number;
};

export const DOC_CATEGORIES = [
  { key: "runbook", vi: "Runbook vận hành", en: "Runbook" },
  { key: "deployment", vi: "Triển khai / Deploy", en: "Deployment" },
  { key: "incident", vi: "Xử lý sự cố", en: "Incident" },
  { key: "backup_dr", vi: "Backup & DR", en: "Backup & DR" },
  { key: "architecture", vi: "Kiến trúc", en: "Architecture" },
  { key: "other", vi: "Khác", en: "Other" },
] as const;

type Translate = <T>(vi: T, en: T) => T;

/** The names to show. Only a top level folder can be one of the usual ones. */
export const folderNames = (parts: string[], t: Translate) => parts.map((part, i) => {
  const usual = i === 0 ? DOC_CATEGORIES.find((item) => item.key === part) : undefined;
  return usual ? t(usual.vi, usual.en) : part;
});
export const folderName = (parts: string[], t: Translate) => folderNames(parts, t).at(-1) ?? t("Ngoài cùng", "Top level");

export const folderParts = (path: string) => path.split("/").map((part) => part.trim()).filter(Boolean);
export const docParts = (doc: { category: string; title: string }) => folderParts(`${doc.category}/${doc.title}`);
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const pathFits = (parts: string[]) => (parts.at(-1)?.length ?? 0) <= 200 && parts.slice(0, -1).join("/").length <= 300;

/** Joins a folder and what was typed under it. "Runbook" typed at the top is the usual Runbook folder. */
export function joinPath(parent: string[], below: string) {
  const [first = "", ...rest] = [...parent, ...folderParts(below)];
  const same = (name: string) => name.toLowerCase() === first.toLowerCase();
  const usual = DOC_CATEGORIES.find((item) => same(item.key) || same(item.vi) || same(item.en));
  return [usual?.key ?? first, ...rest].filter(Boolean);
}

/** Text written in the app counts as a file. */
const fileCount = (doc: ProjectDocRow) => doc.files.length + (doc.kind === "markdown" ? 1 : 0);
export const countFiles = (docs: ProjectDocRow[]) => docs.reduce((sum, doc) => sum + fileCount(doc), 0);

export function buildFolders(docs: ProjectDocRow[]): DocFolder[] {
  const top: DocFolder = { key: "", parts: [], doc: null, folders: [], count: 0 };
  // Oldest first, so that of two folders with one name the same one always leads.
  for (const doc of [...docs].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const parts = docParts(doc);
    if (!parts.length) parts.push(doc.title);
    const files = fileCount(doc);
    let folder = top;
    parts.forEach((_, i) => {
      const path = parts.slice(0, i + 1);
      const key = path.join("/");
      const last = i === parts.length - 1;
      let next = folder.folders.find((item) => item.key === key);
      if (!next || (last && next.doc)) {
        next = { key: next ? `${key}/${doc.id}` : key, parts: path, doc: null, folders: [], count: 0 };
        folder.folders.push(next);
      }
      next.count += files;
      folder = next;
    });
    folder.doc = doc;
  }
  const rank = (folder: DocFolder) => {
    const at = DOC_CATEGORIES.findIndex((item) => item.key === folder.key);
    return at < 0 ? DOC_CATEGORIES.length : at;
  };
  const sort = (folders: DocFolder[]) => {
    folders.sort((a, b) => rank(a) - rank(b) || (a.parts.at(-1) ?? "").localeCompare(b.parts.at(-1) ?? "", "vi", { numeric: true }));
    folders.forEach((folder) => sort(folder.folders));
  };
  sort(top.folders);
  return top.folders;
}

export const allFolders = (folders: DocFolder[]): DocFolder[] => folders.flatMap((folder) => [folder, ...allFolders(folder.folders)]);
export const docsWithin = (folder: DocFolder): ProjectDocRow[] => allFolders([folder]).flatMap((item) => item.doc ?? []);

/** Keeps the folders that match and the ones that lead to them. */
export const pickFolders = (folders: DocFolder[], match: (doc: ProjectDocRow) => boolean): DocFolder[] =>
  folders.flatMap((folder) => {
    const inside = pickFolders(folder.folders, match);
    return inside.length || (folder.doc && match(folder.doc)) ? [{ ...folder, folders: inside }] : [];
  });

const safeName = (name: string) => name.replace(/[\\/:*?"<>|]/g, "_").trim().replace(/^\.*$/, "_");

/** Saves one file as it is, or several as a ZIP that keeps their folders. */
export async function downloadDocs(
  docs: ProjectDocRow[], name: string, folderOf: (doc: ProjectDocRow) => string[], onProgress: (done: number, total: number) => void,
) {
  const files: { id: string; path: string[]; name: string }[] = [];
  let done = 0;
  for (const doc of docs) {
    const detail = await api<ProjectDocDetail>("GET", `/docs/${doc.id}`);
    const folder = folderOf(doc).map(safeName);
    if (detail.doc.kind === "markdown" && detail.doc.content) {
      files.push({ id: "", path: folder, name: `${safeName(docParts(doc).at(-1) ?? "")}.md\0${detail.doc.content}` });
    }
    for (const file of detail.files) files.push({ id: file.id, path: folder, name: file.name });
    onProgress(0, docs.length);
  }
  const read = async (file: (typeof files)[number]) => {
    const [title = "", text] = file.name.split("\0");
    return { title: safeName(title), data: text === undefined ? await download(`/doc-files/${file.id}`) : new TextEncoder().encode(text) };
  };
  const [only] = files;
  if (!only) return false;
  if (files.length === 1) {
    const { title, data } = await read(only);
    saveFile(new Blob([data as BlobPart]), title);
    return true;
  }
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  for (const file of files) {
    const { title, data } = await read(file);
    const dot = title.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [title.slice(0, dot), title.slice(dot)] : [title, ""];
    let path = [...file.path, title].join("/");
    for (let n = 2; zip.file(path); n++) path = [...file.path, `${stem} (${n})${extension}`].join("/");
    zip.file(path, data);
    onProgress(++done, files.length);
  }
  saveFile(await zip.generateAsync({ type: "blob" }), `${safeName(name)}.zip`);
  return true;
}

export type UploadItem = { file: File; folder: string };

/** Files the system or an editor leaves behind, never meant as documents. */
const isJunk = ({ file, folder }: UploadItem) =>
  /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|\._.*)$/i.test(file.name) || folderParts(folder).some((part) => part === ".git" || part === "__MACOSX");

export const pickedItems = (files: Iterable<File>): UploadItem[] =>
  Array.from(files, (file) => ({ file, folder: (file.webkitRelativePath ?? "").split("/").slice(0, -1).join("/").normalize("NFC") })).filter((item) => !isJunk(item));

/** Dropped folders arrive as entries that must be walked. Call it before the drop event ends. */
export async function droppedItems(data: DataTransfer): Promise<UploadItem[]> {
  const entries = Array.from(data.items, (item) => item.webkitGetAsEntry?.()).filter((entry) => !!entry);
  if (!entries.length) return pickedItems(data.files);
  const out: UploadItem[] = [];
  const walk = async (entry: FileSystemEntry, folder: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((done, fail) => (entry as FileSystemFileEntry).file(done, fail));
      out.push({ file, folder });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const inside = folder ? `${folder}/${entry.name}` : entry.name;
    // Each call returns only part of a large folder.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((done, fail) => reader.readEntries(done, fail));
      if (!batch.length) break;
      for (const child of batch) await walk(child, inside);
    }
  };
  for (const entry of entries) await walk(entry, "");
  return out.map((item) => ({ ...item, folder: item.folder.normalize("NFC") })).filter((item) => !isJunk(item));
}

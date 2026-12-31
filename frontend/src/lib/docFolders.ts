import type { ProjectDocDetail, ProjectDocRow } from "../api/types";
import { api, download, saveFile } from "../api/client";

/** A document's category is its folder. "Network/Diagrams" is a folder inside another. */
export type DocFolder = { path: string; name: string; folders: DocFolder[]; docs: ProjectDocRow[]; count: number };

export const folderParts = (category: string) => category.split("/").map((part) => part.trim()).filter(Boolean);
export const MAX_FOLDER_CHARS = 300;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function buildFolders(docs: ProjectDocRow[], usual: readonly string[]): DocFolder[] {
  const top: DocFolder = { path: "", name: "", folders: [], docs: [], count: 0 };
  for (const doc of docs) {
    let folder = top;
    for (const name of folderParts(doc.category || "other")) {
      const path = folder.path ? `${folder.path}/${name}` : name;
      let next = folder.folders.find((item) => item.path === path);
      if (!next) {
        next = { path, name, folders: [], docs: [], count: 0 };
        folder.folders.push(next);
      }
      next.count++;
      folder = next;
    }
    folder.docs.push(doc);
  }
  const rank = (path: string) => {
    const at = usual.indexOf(path);
    return at < 0 ? usual.length : at;
  };
  const sort = (folders: DocFolder[]) => {
    folders.sort((a, b) => rank(a.path) - rank(b.path) || a.name.localeCompare(b.name, "vi", { numeric: true }));
    folders.forEach((folder) => sort(folder.folders));
  };
  sort(top.folders);
  return top.folders;
}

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
      files.push({ id: "", path: folder, name: `${safeName(doc.title)}.md\0${detail.doc.content}` });
    }
    const own = detail.files.length > 1 ? [safeName(doc.title)] : [];
    for (const file of detail.files) files.push({ id: file.id, path: [...folder, ...own], name: file.name });
    onProgress(0, docs.length);
  }
  const read = async (file: (typeof files)[number]) => {
    const [title = "", text] = file.name.split("\0");
    return { title: safeName(title), data: text === undefined ? await download(`/doc-files/${file.id}`) : new TextEncoder().encode(text) };
  };
  const [only] = files;
  if (!only) return false;
  if (docs.length === 1 && files.length === 1) {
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
  Array.from(files, (file) => ({ file, folder: (file.webkitRelativePath ?? "").split("/").slice(0, -1).join("/") })).filter((item) => !isJunk(item));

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
  return out.filter((item) => !isJunk(item));
}

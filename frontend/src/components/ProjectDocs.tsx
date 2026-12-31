import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "react-router";
import { api } from "../api/client";
import type {
  CreatedWikiHubPage,
  DocStatus,
  Project,
  ProjectDocDetail,
  ProjectDocFile,
  ProjectDocRevision,
  ProjectDocRow,
  ProjectWikiHubBinding,
  WikiHubPageDetail,
  WikiHubPageList,
  WikiHubPageSummary,
  WikiHubPinnedPage,
  WikiHubSpace,
} from "../api/types";
import { type DocFolder, type UploadItem, allFolders, buildFolders, countFiles, docParts, docsWithin, downloadDocs, folderName, folderNames, folderParts, joinPath, pathFits, pickFolders, pickedItems } from "../lib/docFolders";
import { ago, dateTime, matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { MarkdownView, diffLines, sanitizeWikiHtml } from "../lib/markdown";
import { useMe } from "../me";
import { DocFiles } from "./DocFiles";
import { DocUpload, FolderIcon, FolderPicker, NewFolderDialog } from "./DocUpload";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icon";
import { Skeleton } from "./Skeleton";
import { toast } from "./toast";
import { Button, Dialog, Empty, ErrorMessage, Loading, Status } from "./ui";
import { useKept, useUndoDelete } from "./undoDelete";

function useDocConfirmation() {
  const t = useT();
  const [request, setRequest] = useState<{ message: string; resolve: (confirmed: boolean) => void } | null>(null);
  const ask = (message: string) => new Promise<boolean>((resolve) => setRequest({ message, resolve }));
  const finish = (confirmed: boolean) => {
    setRequest(null);
    request?.resolve(confirmed);
  };
  const confirmation = request && (
    <Dialog dirty={false} title={t("Xác nhận", "Confirm")} onClose={() => finish(false)}>
      <p>{request.message}</p>
      <div className="cluster justify-end">
        <Button data-autofocus onClick={() => finish(false)}>{t("Hủy", "Cancel")}</Button>
        <Button variant="danger" onClick={() => finish(true)}>{t("Xác nhận", "Confirm")}</Button>
      </div>
    </Dialog>
  );
  return { ask, confirmation };
}

function docStatusMeta(status: DocStatus, t: <T>(vi: T, en: T) => T): [string, "ok" | "warn" | "off"] {
  switch (status) {
    case "published":
      return [t("Chính thức", "Published"), "ok"];
    case "draft":
      return [t("Nháp", "Draft"), "warn"];
    case "deprecated":
      return [t("Lỗi thời", "Deprecated"), "off"];
  }
}

type TreeNode = {
  page: WikiHubPageSummary;
  depth: number;
};

function buildWikiTree(pages: WikiHubPageSummary[], rootPageId: string): TreeNode[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const children = new Map<string, WikiHubPageSummary[]>();
  const roots: WikiHubPageSummary[] = [];

  for (const page of pages) {
    const parentId = page.parent_id;
    if (parentId && parentId !== page.id && byId.has(parentId) && page.id !== rootPageId) {
      const list = children.get(parentId) ?? [];
      list.push(page);
      children.set(parentId, list);
    } else {
      roots.push(page);
    }
  }

  const sortPages = (list: WikiHubPageSummary[]) =>
    list.sort((a, b) => a.position - b.position || a.title.localeCompare(b.title, "vi"));
  sortPages(roots);
  for (const list of children.values()) sortPages(list);

  const out: TreeNode[] = [];
  const visited = new Set<string>();
  const walk = (node: WikiHubPageSummary, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    out.push({ page: node, depth });
    for (const child of children.get(node.id) ?? []) {
      walk(child, Math.min(depth + 1, 5));
    }
  };
  for (const root of roots) walk(root, 0);
  return out;
}

export function ProjectDocs({ project }: { project: Project }) {
  const t = useT();
  const client = useQueryClient();
  const { canManageProjectDocs } = useMe();
  const canEdit = canManageProjectDocs(project.id) && !project.archived;
  const [params, setParams] = useSearchParams();

  const [sourceFilter, setSourceFilter] = useState<"all" | "internal" | "wikihub">("all");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | DocStatus>("all");

  const [selectedWikiPageId, setSelectedWikiPageId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ detail: ProjectDocDetail; folder: DocFolder } | null>(null);
  const [revisionsDocId, setRevisionsDocId] = useState<string | null>(null);
  const [bindingDialogOpen, setBindingDialogOpen] = useState(false);
  const [createWikiDialogOpen, setCreateWikiDialogOpen] = useState(false);
  const { ask, confirmation } = useDocConfirmation();
  const remove = useUndoDelete();
  const [actionError, setActionError] = useState<unknown>(null);

  const leaveFiles = useRef<((action: () => void) => void) | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  const docsQuery = useKept(useQuery({
    queryKey: ["project-docs", project.id],
    queryFn: () => api<ProjectDocRow[]>("GET", `/projects/${project.id}/docs`),
  }));

  const bindingQuery = useQuery({
    queryKey: ["project-wikihub", project.id],
    queryFn: () => api<ProjectWikiHubBinding>("GET", `/projects/${project.id}/wikihub`),
  });

  const binding = bindingQuery.data;
  const wikiConfigured = !!binding?.configured;
  const wikiBound = wikiConfigured && !!binding?.space_key;

  const wikiPagesQuery = useQuery({
    queryKey: ["project-wikihub-pages", project.id, binding?.space_key, binding?.root_page_id],
    queryFn: () => api<WikiHubPageList>("GET", `/projects/${project.id}/wikihub/pages`),
    enabled: wikiBound,
  });

  const docs = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const folders = useMemo(() => buildFolders(docs), [docs]);
  const urlDocId = params.get("doc");
  const urlFolder = params.get("folder");
  const selected = useMemo(() => {
    if (selectedWikiPageId) return null;
    const all = allFolders(folders);
    const byDoc = (id: string | undefined) => all.find((folder) => folder.doc && folder.doc.id === id);
    return (urlDocId && byDoc(urlDocId)) || (urlFolder && all.find((folder) => folder.key === urlFolder)) || byDoc(docs[0]?.id) || null;
  }, [docs, folders, selectedWikiPageId, urlDocId, urlFolder]);
  const selectedInternalId = selected?.doc?.id ?? null;

  const detailQuery = useKept(useQuery({
    queryKey: ["project-doc-detail", selectedInternalId],
    queryFn: () => api<ProjectDocDetail>("GET", `/docs/${selectedInternalId}`),
    enabled: !!selectedInternalId,
  }));

  const wikiPageDetailQuery = useQuery({
    queryKey: ["project-wikihub-page", project.id, selectedWikiPageId],
    queryFn: () =>
      api<WikiHubPageDetail>(
        "GET",
        `/projects/${project.id}/wikihub/page?page_id=${encodeURIComponent(selectedWikiPageId ?? "")}`,
      ),
    enabled: wikiConfigured && !!selectedWikiPageId,
  });

  const openAt = (key: "doc" | "folder", value: string) => {
    setSelectedWikiPageId(null);
    const next = new URLSearchParams(params);
    next.set("tab", "docs");
    next.delete("doc");
    next.delete("folder");
    next.set(key, value);
    setParams(next, { replace: true });
  };
  const openFolder = (folder: DocFolder) => folder.doc ? openAt("doc", folder.doc.id) : openAt("folder", folder.key);

  const selectWikiPage = (pageId: string) => {
    const open = () => {
      setSelectedWikiPageId(pageId);
      if (params.has("doc") || params.has("folder")) {
        const next = new URLSearchParams(params);
        next.delete("doc");
        next.delete("folder");
        setParams(next, { replace: true });
      }
    };
    if (leaveFiles.current) leaveFiles.current(open);
    else open();
  };

  const shownFolders = useMemo(() => {
    if (statusFilter === "all" && !search.trim()) return folders;
    return pickFolders(folders, (doc) => {
      if (statusFilter !== "all" && doc.status !== statusFilter) return false;
      const names = doc.files.map((file) => file.name).join(" ");
      return !search.trim() || matches(`${folderNames(docParts(doc), t).join(" ")} ${names} ${doc.tags.join(" ")} ${doc.excerpt} ${doc.updated_by}`, search);
    });
  }, [folders, statusFilter, search, t]);
  const [uploading, setUploading] = useState<{ items: UploadItem[]; auto?: boolean } | null>(null);
  const [newFolder, setNewFolder] = useState(false);
  const here = selected?.parts.join("/") ?? "runbook";
  const folderInput = useRef<HTMLInputElement>(null);
  const [downloading, setDownloading] = useState<{ done: number; total: number } | null>(null);
  const startUpload = (items: UploadItem[], auto?: boolean) => {
    if (items.length) setUploading({ items, auto });
    else toast(t("Không có tệp nào để tải lên.", "There are no files to upload."));
  };
  /** `within` is left out of the paths in the ZIP, which carries its name already. */
  const downloadAll = async (list: ProjectDocRow[], name: string, within = 0) => {
    setDownloading({ done: 0, total: list.length });
    setActionError(null);
    try {
      const found = await downloadDocs(list, name, (doc) => folderNames(docParts(doc), t).slice(within), (done, total) => setDownloading({ done, total }));
      if (!found) toast(t("Chưa có tệp nào để tải.", "There are no files to download."));
    } catch (failure) {
      setActionError(failure);
    } finally {
      setDownloading(null);
    }
  };

  const wikiTree = useMemo(() => {
    const pages = wikiPagesQuery.data?.pages ?? [];
    const tree = buildWikiTree(pages, binding?.root_page_id ?? "");
    if (!search.trim()) return tree;
    return tree.filter((item) => matches(`${item.page.title} ${item.page.excerpt} ${item.page.slug}`, search));
  }, [wikiPagesQuery.data?.pages, binding?.root_page_id, search]);

  const pinnedWikiPages = useMemo(() => {
    const list = binding?.pinned_pages ?? [];
    if (!search.trim()) return list;
    return list.filter((p) => matches(`${p.title} ${p.space_key} ${p.slug}`, search));
  }, [binding?.pinned_pages, search]);

  const refreshDocs = async (selectId?: string | null) => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["project-docs", project.id] }),
      client.invalidateQueries({ queryKey: ["project-doc-detail"] }),
    ]);
    if (selectId) openAt("doc", selectId);
  };

  /** Says why a folder cannot be moved or renamed to `parts`. */
  const checkMove = (folder: DocFolder, parts: string[]) => {
    const path = parts.join("/");
    if (allFolders(folders).some((other) => other !== folder && other.parts.join("/") === path)) {
      throw new Error(t("Đã có thư mục tên này.", "There is already a folder with this name."));
    }
    if (docsWithin(folder).some((doc) => !pathFits([...parts, ...docParts(doc).slice(folder.parts.length)]))) {
      throw new Error(t("Tên hoặc đường dẫn quá dài.", "The name or path is too long."));
    }
  };
  /** Each folder keeps its own path, so the ones inside are changed along with it. */
  const moveFolder = async (folder: DocFolder, parts: string[], moved?: string) => {
    checkMove(folder, parts);
    try {
      for (const row of docsWithin(folder)) {
        if (row.id === moved) continue;
        const { doc } = await api<ProjectDocDetail>("GET", `/docs/${row.id}`);
        const path = [...parts, ...docParts(row).slice(folder.parts.length)];
        const { tags, kind, content, status, pinned, restricted, version } = doc;
        await api("PATCH", `/docs/${row.id}`, {
          title: path.at(-1), category: path.slice(0, -1).join("/"), tags, kind, content, status, pinned, restricted, version,
          summary: t("Đổi tên hoặc chuyển thư mục", "Folder renamed or moved"),
        });
      }
    } finally {
      await refreshDocs();
    }
    if (!folder.doc) openAt("folder", parts.join("/"));
  };

  const handleDeleteFile = (file: ProjectDocFile) => remove({ id: file.id, path: `/doc-files/${file.id}`, name: file.name });

  const deleteFolder = async (folder: DocFolder) => {
    const name = folderName(folder.parts, t);
    const inside = docsWithin(folder);
    const nested = allFolders(folder.folders).length;
    const extra = nested ? t(`${nested} thư mục con và `, `${nested} ${nested === 1 ? "subfolder" : "subfolders"} and `) : "";
    if (!(await ask(t(
      `Xóa thư mục "${name}" cùng ${extra}${folder.count} tệp bên trong, kể cả các bản trước?`,
      `Delete the folder "${name}" with ${extra}${folder.count} ${folder.count === 1 ? "file" : "files"} inside, earlier versions included?`,
    )))) return;
    const [only] = inside;
    // The address keeps pointing at the folder, so Undo opens it again.
    if (only && inside.length === 1) return remove({ id: only.id, path: `/docs/${only.id}`, name });
    setActionError(null);
    try {
      // The deepest go first: if one fails, what is left still has its place.
      for (const doc of inside.reverse()) await api("DELETE", `/docs/${doc.id}`);
      toast(t(`Đã xóa thư mục "${name}"`, `Deleted the folder "${name}"`));
    } catch (failure) {
      setActionError(failure);
    } finally {
      await refreshDocs();
    }
  };

  const showInternal = sourceFilter === "all" || sourceFilter === "internal";
  const showWikiHub = wikiConfigured && (sourceFilter === "all" || sourceFilter === "wikihub");

  return (
    <div className="proj-body flex flex-col gap-4">
      <ErrorMessage error={docsQuery.error ?? actionError} />

      {/* Top filter & actions bar */}
      <section className="profile-card flex-none">
        <div className="profile-card__body flex flex-col gap-3 !py-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {wikiConfigured && (
                <div className="inline-flex rounded-lg border border-border bg-subtle p-0.5 text-[12px]" role="group" aria-label={t("Nguồn tài liệu", "Documentation source")}>
                  {(
                    [
                      ["all", t("Tất cả", "All")],
                      ["internal", t("Nội bộ", "Internal")],
                      ["wikihub", "WikiHub"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSourceFilter(val)}
                      className={`cursor-pointer rounded-md border-0 px-2.5 py-1 font-medium transition-colors ${
                        sourceFilter === val ? "bg-surface text-text shadow-xs" : "bg-transparent text-muted hover:text-text"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <div className="relative min-w-[200px] flex-1 sm:w-[250px] sm:flex-none">
                <input
                  type="search"
                  className="input !h-8 !text-[12.5px]"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("Tìm thư mục, tệp, tag…", "Search folders, files, tags…")}
                  aria-label={t("Tìm tài liệu", "Search docs")}
                />
              </div>

              {showInternal && (
                  <select
                    className="input !h-8 !w-auto !text-[12.5px]"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as "all" | DocStatus)}
                    aria-label={t("Lọc theo trạng thái", "Filter by status")}
                  >
                    <option value="all">{t("Mọi trạng thái", "All statuses")}</option>
                    <option value="published">{t("Chính thức", "Published")}</option>
                    <option value="draft">{t("Nháp", "Draft")}</option>
                    <option value="deprecated">{t("Lỗi thời", "Deprecated")}</option>
                  </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canEdit && wikiConfigured && (
                <Button small onClick={() => setBindingDialogOpen(true)}>
                  <Icon name="link" size={13} />
                  {wikiBound ? t("Cấu hình WikiHub", "WikiHub link") : t("Liên kết WikiHub", "Link WikiHub")}
                </Button>
              )}
              {canEdit && wikiBound && binding?.can_write && (
                <Button small onClick={() => setCreateWikiDialogOpen(true)}>
                  <Icon name="externalLink" size={13} />
                  {t("Tạo trang WikiHub", "New WikiHub page")}
                </Button>
              )}
              {canEdit && (
                <>
                <input
                  ref={(el) => {
                    folderInput.current = el;
                    el?.setAttribute("webkitdirectory", "");
                  }}
                  type="file"
                  multiple
                  className="hidden"
                  aria-label={t("Thư mục tải lên", "Folder to upload")}
                  onChange={(e) => {
                    const items = pickedItems(e.target.files ?? []);
                    e.target.value = "";
                    startUpload(items);
                  }}
                />
                <Button small onClick={() => setNewFolder(true)}>
                  <Icon name="directoryPlus" size={14} />
                  {t("Thư mục mới", "New folder")}
                </Button>
                <Button small onClick={() => folderInput.current?.click()}>
                  <Icon name="directory" size={13} />
                  {t("Tải thư mục lên", "Upload folder")}
                </Button>
                <Button small variant="primary" onClick={() => setUploading({ items: [] })}>
                  <Icon name="upload" size={13} />
                  {t("Tải tệp lên", "Upload files")}
                </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Main Split Workspace: List/Tree on Left, Reader on Right */}
      <div className="grid min-h-[480px] grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
        {/* Left Navigation Column */}
        <div className="flex min-w-0 flex-col gap-4">
          {showInternal && (
            <section className="profile-card">
              <div className="profile-card__head">
                <div className="flex items-center gap-2">
                  <h2>{t("Tài liệu nội bộ", "Internal docs")}</h2>
                  <span className="proj-count-pill">{countFiles(docs)}</span>
                </div>
                {docs.length > 0 && (
                  <Button small variant="quiet" className="ml-auto" disabled={!!downloading} title={t("Tải mọi thư mục thành một tệp ZIP", "Download every folder as one ZIP")} onClick={() => void downloadAll(docs, `${project.code} docs`)}>
                    <Icon name="download" size={13} />
                    {downloading ? `${downloading.done}/${downloading.total}` : t("Tải tất cả", "Download all")}
                  </Button>
                )}
                <span className="text-[11px] text-muted" title={t("Mã hóa AES-256-GCM trong PostgreSQL", "AES-256-GCM encrypted in PostgreSQL")}>
                  <Icon name="lock" size={11} className="mr-0.5 inline" />
                  {t("Đã mã hóa", "Encrypted")}
                </span>
              </div>
              <div className="profile-card__body !p-2">
                {docsQuery.isPending ? (
                  <Loading />
                ) : shownFolders.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[12.5px] text-muted">
                    {docs.length === 0
                      ? t("Chưa có tài liệu vận hành nội bộ nào cho dự án này.", "No internal operational docs for this project yet.")
                      : t("Không có thư mục nào khớp bộ lọc.", "No folders match the current filters.")}
                  </div>
                ) : (
                  <ul className="flex flex-col gap-0.5" aria-label={t("Thư mục tài liệu", "Document folders")}>
                    {shownFolders.map((folder) => (
                      <FolderTreeItem
                        key={folder.key}
                        folder={folder}
                        level={0}
                        isOpen={(key) => !!search.trim() || !closed.has(key)}
                        onToggle={(key) => setClosed((before) => {
                          const next = new Set(before);
                          if (!next.delete(key)) next.add(key);
                          return next;
                        })}
                        selected={selected?.key ?? null}
                        onSelect={openFolder}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {showWikiHub && (
            <section className="profile-card">
              <div className="profile-card__head">
                <div className="flex items-center gap-2">
                  <h2>{binding?.site_name || "WikiHub"}</h2>
                  {wikiBound && (
                    <span className="proj-code-badge !text-[11px]">{binding?.space_key}</span>
                  )}
                </div>
                {wikiBound && binding?.public_url && (
                  <a
                    href={`${binding.public_url.replace(/\/+$/, "")}/spaces/${encodeURIComponent(binding.space_key)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link inline-flex items-center gap-1 text-[11.5px]"
                  >
                    {t("Mở Space", "Open Space")}
                    <Icon name="externalLink" size={11} />
                  </a>
                )}
              </div>
              <div className="profile-card__body !p-2">
                {!wikiBound && pinnedWikiPages.length === 0 ? (
                  <div className="px-3 py-5 text-center text-[12.5px] text-muted">
                    <p>{t("Dự án này chưa liên kết tới Space nào trên WikiHub.", "This project is not linked to a WikiHub Space yet.")}</p>
                    {canEdit && (
                      <div className="mt-2.5">
                        <Button small onClick={() => setBindingDialogOpen(true)}>
                          <Icon name="link" size={13} />
                          {t("Liên kết WikiHub Space", "Link WikiHub Space")}
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {pinnedWikiPages.length > 0 && (
                      <div className="rounded-lg border border-border/70 bg-subtle/40 p-2">
                        <div className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                          {t("Trang WikiHub đã ghim", "Pinned WikiHub pages")}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          {pinnedWikiPages.map((pin) => {
                            const active = selectedWikiPageId === pin.id;
                            return (
                              <button
                                key={pin.id}
                                type="button"
                                onClick={() => selectWikiPage(pin.id)}
                                className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                                  active ? "bg-accent-soft/60 font-semibold text-accent" : "bg-transparent text-text hover:bg-subtle"
                                }`}
                              >
                                <span className="text-accent">★</span>
                                <span className="min-w-0 flex-1 truncate">{pin.title}</span>
                                <span className="mono flex-none text-[11px] text-muted">{pin.space_key}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {wikiBound && (
                      <>
                        {binding?.root_page_title && (
                          <div className="px-2 text-[11px] text-muted">
                            {t("Thư mục gốc:", "Root page:")} <strong className="text-text">{binding.root_page_title}</strong>
                          </div>
                        )}
                        {wikiPagesQuery.isPending ? (
                          <Loading />
                        ) : wikiPagesQuery.error ? (
                          <ErrorMessage error={wikiPagesQuery.error} />
                        ) : wikiTree.length === 0 ? (
                          <div className="px-3 py-4 text-center text-[12.5px] text-muted">
                            {t("Không có trang WikiHub nào phù hợp.", "No matching WikiHub pages.")}
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            {wikiTree.map(({ page, depth }) => {
                              const active = selectedWikiPageId === page.id;
                              return (
                                <button
                                  key={page.id}
                                  type="button"
                                  onClick={() => selectWikiPage(page.id)}
                                  style={{ paddingLeft: `${10 + depth * 14}px` }}
                                  className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 py-1.5 pr-2 text-left text-[12.5px] transition-colors ${
                                    active
                                      ? "bg-accent-soft/50 font-semibold text-accent"
                                      : "bg-transparent text-text hover:bg-subtle/70"
                                  }`}
                                >
                                  <Icon name="docs" size={13} className="flex-none opacity-70" />
                                  <span className="min-w-0 flex-1 truncate">{page.title}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        {/* Right Reader / Preview Column */}
        <section className="profile-card min-w-0">
          {selectedWikiPageId ? (
            wikiPageDetailQuery.isPending ? (
              <div className="p-6"><Skeleton shape="detail" /></div>
            ) : wikiPageDetailQuery.error ? (
              <div className="p-6"><ErrorMessage error={wikiPageDetailQuery.error} /></div>
            ) : wikiPageDetailQuery.data ? (
              <WikiHubPageReader
                detail={wikiPageDetailQuery.data}
                publicUrl={binding?.public_url ?? ""}
              />
            ) : null
          ) : selected ? (
            selected.doc && detailQuery.isPending ? (
              <div className="p-6"><Skeleton shape="detail" /></div>
            ) : selected.doc && detailQuery.error ? (
              <div className="p-6"><ErrorMessage error={detailQuery.error} /></div>
            ) : (
              <FolderView
                key={selected.doc?.id ?? selected.key}
                folder={selected}
                folders={folders}
                detail={selected.doc ? detailQuery.data ?? null : null}
                canEdit={canEdit}
                leave={leaveFiles}
                downloading={!!downloading}
                onOpen={openFolder}
                onDownload={() => void downloadAll(docsWithin(selected), folderName(selected.parts, t), selected.parts.length)}
                onRename={(name) => moveFolder(selected, joinPath(selected.parts.slice(0, -1), name))}
                onEdit={(detail) => setEditing({ detail, folder: selected })}
                onOpenHistory={setRevisionsDocId}
                onDelete={() => void deleteFolder(selected)}
                onAddFiles={(items) => startUpload(items, true)}
                onDeleteFile={handleDeleteFile}
              />
            )
          ) : (
            <div className="p-8">
              <Empty title={t("Chưa chọn thư mục", "No folder selected")}>
                {t(
                  "Chọn một thư mục hoặc trang WikiHub ở danh sách bên trái để xem nội dung.",
                  "Select a folder or WikiHub page from the left to see what is in it.",
                )}
              </Empty>
            </div>
          )}
        </section>
      </div>

      {confirmation}
      {uploading && (
        <DocUpload
          projectId={project.id}
          docs={docs}
          folders={folders}
          parent={here}
          initial={uploading.items}
          auto={uploading.auto}
          onClose={() => setUploading(null)}
          onChanged={(docId) => void refreshDocs(docId)}
        />
      )}
      {newFolder && (
        <NewFolderDialog
          projectId={project.id}
          docs={docs}
          folders={folders}
          parent={here}
          onClose={() => setNewFolder(false)}
          onCreated={(docId) => {
            flushSync(() => setNewFolder(false));
            void refreshDocs(docId);
          }}
        />
      )}
      {editing && (
        <DocEditorDialog
          detail={editing.detail}
          folder={editing.folder}
          folders={folders}
          onCheckMove={(parts) => checkMove(editing.folder, parts)}
          onMoveInside={(parts) => moveFolder(editing.folder, parts, editing.detail.doc.id)}
          onClose={() => setEditing(null)}
          onSaved={(docId) => {
            flushSync(() => setEditing(null));
            void refreshDocs(docId);
          }}
        />
      )}

      {/* Revision History & Diff Dialog */}
      {revisionsDocId && detailQuery.data && detailQuery.data.doc.id === revisionsDocId && (
        <RevisionHistoryDialog
          doc={detailQuery.data.doc}
          canEdit={canEdit}
          onClose={() => setRevisionsDocId(null)}
          onRestored={() => {
            setRevisionsDocId(null);
            void refreshDocs(revisionsDocId);
          }}
        />
      )}

      {/* WikiHub Project Binding Dialog */}
      {bindingDialogOpen && binding && (
        <WikiHubBindingDialog
          projectId={project.id}
          binding={binding}
          onClose={() => setBindingDialogOpen(false)}
          onSaved={() => {
            setBindingDialogOpen(false);
            setSelectedWikiPageId(null);
            void client.invalidateQueries({ queryKey: ["project-wikihub", project.id] });
            void client.invalidateQueries({ queryKey: ["project-wikihub-pages", project.id] });
          }}
        />
      )}

      {/* Create Page on WikiHub Dialog */}
      {createWikiDialogOpen && binding && (
        <CreateWikiHubPageDialog
          projectId={project.id}
          binding={binding}
          pages={wikiPagesQuery.data?.pages ?? []}
          onClose={() => setCreateWikiDialogOpen(false)}
          onCreated={(created) => {
            flushSync(() => setCreateWikiDialogOpen(false));
            void client.invalidateQueries({ queryKey: ["project-wikihub-pages", project.id] });
            selectWikiPage(created.id);
          }}
        />
      )}
    </div>
  );
}

function FolderTreeItem({ folder, level, isOpen, onToggle, selected, onSelect }: {
  folder: DocFolder;
  level: number;
  isOpen: (key: string) => boolean;
  onToggle: (key: string) => void;
  selected: string | null;
  onSelect: (folder: DocFolder) => void;
}) {
  const t = useT();
  const open = isOpen(folder.key);
  const name = folderName(folder.parts, t);
  const active = selected === folder.key;
  const { doc } = folder;
  return (
    <li>
      <div className={`flex items-center rounded-md ${active ? "bg-accent-soft/60" : "hover:bg-subtle"}`} style={{ paddingLeft: Math.min(level, 8) * 16 }}>
        {folder.folders.length ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t(`Thu gọn ${name}`, `Collapse ${name}`) : t(`Mở rộng ${name}`, `Expand ${name}`)}
            onClick={() => onToggle(folder.key)}
            className="grid size-7 flex-none cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 text-muted hover:text-text"
          >
            <Icon name={open ? "down" : "right"} size={13} />
          </button>
        ) : <span className="w-7 flex-none" />}
        <button
          type="button"
          data-folder={folder.key}
          aria-current={active || undefined}
          onClick={() => onSelect(folder)}
          className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent py-1.5 pr-2 pl-0 text-left text-[13px] ${active ? "font-semibold text-accent" : "text-text"}`}
        >
          <FolderIcon />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {doc?.pinned && <span className="mr-1 text-accent" title={t("Đã ghim", "Pinned")}>★</span>}
            {name}
          </span>
          {doc && doc.status !== "published" && <Status tone={docStatusMeta(doc.status, t)[1]}>{docStatusMeta(doc.status, t)[0]}</Status>}
          {doc?.restricted && <span title={t("Chỉ Admin, Owner và BO xem được", "Only Admin, Owner and BO can view")}><Icon name="lock" size={12} className="flex-none !text-warn" /></span>}
          <span className="flex-none text-[12px] font-normal tabular-nums text-muted">{folder.count}</span>
        </button>
      </div>
      {open && folder.folders.length > 0 && (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {folder.folders.map((inner) => (
            <FolderTreeItem key={inner.key} folder={inner} level={level + 1} isOpen={isOpen} onToggle={onToggle} selected={selected} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

function FolderTitle({ name, canEdit, onRename }: { name: string; canEdit: boolean; onRename: (name: string) => Promise<void> }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = () => {
    setDraft(null);
    setError(null);
  };
  const save = async () => {
    const next = draft?.trim() ?? "";
    if (!next || saving) return;
    if (next === name) return close();
    if (next.includes("/")) {
      setError(new Error(t("Tên thư mục không được có dấu /.", "A folder name cannot contain /.")));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onRename(next);
      close();
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  };
  if (draft === null) {
    return (
      <div className="flex items-start gap-1">
        <h2 className="!text-[16px] !leading-6 [overflow-wrap:anywhere]">{name}</h2>
        {canEdit && (
          <Button small variant="quiet" className="!h-6 !min-h-6 flex-none !px-1.5" aria-label={t("Đổi tên thư mục", "Rename folder")} title={t("Đổi tên", "Rename")} onClick={() => setDraft(name)}>
            <Icon name="edit" size={13} />
          </Button>
        )}
      </div>
    );
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          autoFocus
          className="input !h-8 min-w-0 flex-1 basis-[220px] !text-[14px]"
          aria-label={t("Tên thư mục", "Folder name")}
          maxLength={200}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") close(); }}
        />
        <Button small type="submit" variant="primary" disabled={saving || !draft.trim()}>{saving ? t("Đang lưu…", "Saving…") : t("Lưu tên", "Save name")}</Button>
        <Button small type="button" disabled={saving} onClick={close}>{t("Hủy", "Cancel")}</Button>
      </div>
      <ErrorMessage error={error} />
    </form>
  );
}

/** What is in a folder: the folders inside it first, then its files. */
function FolderView({ folder, folders, detail, canEdit, leave, downloading, onOpen, onDownload, onRename, onEdit, onOpenHistory, onDelete, onAddFiles, onDeleteFile }: {
  folder: DocFolder;
  folders: DocFolder[];
  /** Missing when the folder only holds other folders. */
  detail: ProjectDocDetail | null;
  canEdit: boolean;
  leave: React.RefObject<((action: () => void) => void) | null>;
  downloading: boolean;
  onOpen: (folder: DocFolder) => void;
  onDownload: () => void;
  onRename: (name: string) => Promise<void>;
  onEdit: (detail: ProjectDocDetail) => void;
  onOpenHistory: (docId: string) => void;
  onDelete: () => void;
  onAddFiles: (items: UploadItem[]) => void;
  onDeleteFile: (file: ProjectDocFile) => void;
}) {
  const t = useT();
  const picker = useRef<HTMLInputElement>(null);
  const doc = detail?.doc;
  const files = detail?.files ?? [];
  const names = folderNames(folder.parts, t);
  const above = folder.parts.slice(0, -1).map((_, i) => {
    const key = folder.parts.slice(0, i + 1).join("/");
    return { key, name: names[i], folder: allFolders(folders).find((item) => item.key === key) };
  });
  const status = doc && docStatusMeta(doc.status, t);
  const inside = folder.folders.length;
  const empty = !inside && !files.length && !doc?.content.trim();

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-[240px]">
          {above.length > 0 && (
            <nav aria-label={t("Đường dẫn thư mục", "Folder path")} className="mb-0.5 flex flex-wrap items-center gap-1 text-[12px] text-muted">
              {above.map((item) => (
                <span key={item.key} className="flex items-center gap-1">
                  <button type="button" className="link cursor-pointer border-0 bg-transparent p-0 text-[12px]" onClick={() => item.folder && onOpen(item.folder)}>{item.name}</button>
                  /
                </span>
              ))}
            </nav>
          )}
          <FolderTitle name={names.at(-1) ?? ""} canEdit={canEdit} onRename={onRename} />
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-muted">
            <span>
              {inside > 0 && `${inside} ${t("thư mục", inside === 1 ? "folder" : "folders")}, `}
              {files.length} {t("tệp", files.length === 1 ? "file" : "files")}
            </span>
            {doc && status && doc.status !== "published" && <Status tone={status[1]}>{status[0]}</Status>}
            {doc?.pinned && <span className="text-accent">★ {t("Đã ghim", "Pinned")}</span>}
            {doc?.restricted && (
              <span className="inline-flex items-center gap-1 text-warn">
                <Icon name="lock" size={11} />
                {t("Chỉ Admin / Owner / BO", "Admin / Owner / BO only")}
              </span>
            )}
            {doc && <span>{t("Cập nhật", "Updated")} {dateTime(doc.updated_at)} · {doc.updated_by}</span>}
            {doc?.tags.map((tag) => <span key={tag}>#{tag}</span>)}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {folder.count > 0 && (
            <Button small variant="quiet" disabled={downloading} onClick={onDownload}>
              <Icon name="download" size={13} />
              {t("Tải tất cả", "Download all")}
            </Button>
          )}
          {detail && (
            <Button small variant="quiet" onClick={() => onOpenHistory(detail.doc.id)} title={t(`Lịch sử thông tin (${detail.revision_count})`, `Details history (${detail.revision_count})`)}>
              <Icon name="restore" size={13} />
              {t("Lịch sử", "History")}
            </Button>
          )}
          {canEdit && detail && (
            <Button small variant="quiet" onClick={() => onEdit(detail)}>
              <Icon name={detail.doc.kind === "file" ? "sliders" : "edit"} size={13} />
              {detail.doc.kind === "file" ? t("Thông tin", "Details") : t("Chỉnh sửa", "Edit")}
            </Button>
          )}
          {canEdit && (
            <>
              <Button small variant="quiet" onClick={onDelete} aria-label={t("Xóa thư mục", "Delete folder")} title={t("Xóa thư mục", "Delete folder")}>
                <Icon name="trash" size={13} />
              </Button>
              <input
                ref={picker}
                type="file"
                multiple
                className="hidden"
                aria-label={t("Thêm tệp vào thư mục này", "Add files to this folder")}
                onChange={(e) => {
                  const items = pickedItems(e.target.files ?? []);
                  e.target.value = "";
                  if (items.length) onAddFiles(items);
                }}
              />
              <Button small title={t("Mọi loại tệp, mỗi tệp tối đa 25 MB", "Any file type, up to 25 MB each")} onClick={() => picker.current?.click()}>
                <Icon name="plus" size={13} />
                {t("Thêm tệp", "Add files")}
              </Button>
            </>
          )}
        </div>
      </div>

      {doc?.content.trim() ? <div className="border-b border-border px-4 py-3"><MarkdownView content={doc.content} /></div> : null}

      {inside > 0 && (
        <ul aria-label={t("Thư mục con", "Subfolders")} className="flex flex-col gap-0.5 p-2 pb-0">
          {folder.folders.map((inner) => (
            <li key={inner.key}>
              <button type="button" onClick={() => onOpen(inner)} className="flex w-full cursor-pointer items-center gap-3 rounded-md border-0 bg-transparent px-2 py-2 text-left hover:bg-subtle/70">
                <FolderIcon />
                <span className="min-w-0 flex-1 text-[13px] font-medium text-text [overflow-wrap:anywhere]">{folderName(inner.parts, t)}</span>
                {inner.doc?.restricted && <Icon name="lock" size={12} className="flex-none !text-warn" />}
                <span className="flex-none text-[12px] text-muted">{inner.count} {t("tệp", inner.count === 1 ? "file" : "files")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {doc && <DocFiles docId={doc.id} files={files} canEdit={canEdit} onDelete={onDeleteFile} leave={leave} />}
      {empty && (
        <p className="px-4 py-8 text-center text-[13px] text-muted">
          {canEdit ? t("Thư mục trống. Bấm Thêm tệp để tải tệp vào đây.", "This folder is empty. Use Add files to put files here.") : t("Thư mục trống.", "This folder is empty.")}
        </p>
      )}
    </div>
  );
}

function WikiHubPageReader({ detail, publicUrl }: { detail: WikiHubPageDetail; publicUrl: string }) {
  const t = useT();
  const safeHtml = useMemo(
    () => sanitizeWikiHtml(detail.content_html, publicUrl),
    [detail.content_html, publicUrl],
  );

  return (
    <div className="flex flex-col">
      <div className="profile-card__head flex-wrap !items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tag !border-accent/40 !text-accent">WikiHub · {detail.space_key}</span>
            <h2 className="!text-[17px] !leading-6">{detail.title}</h2>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
            <span>{detail.space_name}</span>
            {detail.updated_by_name && (
              <>
                <span>·</span>
                <span>{detail.updated_by_name}</span>
              </>
            )}
            <span>·</span>
            <span>{dateTime(detail.updated_at)}</span>
            <span>·</span>
            <span>{t("Chế độ xem nhanh (chỉ đọc)", "Read-only preview")}</span>
          </div>
        </div>
        {detail.external_url && (
          <a
            href={detail.external_url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--primary btn--small"
          >
            <Icon name="externalLink" size={13} />
            {t("Mở / Chỉnh sửa trên WikiHub", "Open / Edit in WikiHub")}
          </a>
        )}
      </div>

      <div className="profile-card__body">
        {safeHtml ? (
          <div
            className="prose-wiki flex flex-col gap-2.5 text-[13.5px] leading-relaxed text-text [&_a]:text-accent [&_a]:underline [&_code]:rounded [&_code]:bg-subtle [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_h1]:mt-2 [&_h1]:text-[19px] [&_h1]:font-semibold [&_h2]:mt-2 [&_h2]:border-b [&_h2]:border-border/60 [&_h2]:pb-1 [&_h2]:text-[16px] [&_h2]:font-semibold [&_h3]:mt-1.5 [&_h3]:text-[14.5px] [&_h3]:font-semibold [&_img]:max-w-full [&_img]:rounded-lg [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-subtle [&_pre]:p-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-subtle [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        ) : (
          <p className="text-[13px] italic text-muted">
            {t("Trang WikiHub này hiện chưa có nội dung.", "This WikiHub page currently has no content.")}
          </p>
        )}
      </div>
    </div>
  );
}

function DocEditorDialog({ detail, folder, folders, onCheckMove, onMoveInside, onClose, onSaved }: {
  detail: ProjectDocDetail;
  folder: DocFolder;
  folders: DocFolder[];
  /** Throws when the folder cannot get this path. */
  onCheckMove: (parts: string[]) => void;
  /** Takes the folders inside along to the new path. */
  onMoveInside: (parts: string[]) => Promise<void>;
  onClose: () => void;
  onSaved: (docId: string) => void;
}) {
  const t = useT();
  const { doc: initialDoc } = detail;
  const { kind } = initialDoc;
  const name = folderName(folder.parts, t);
  const above = folder.parts.slice(0, -1).join("/");

  const [title, setTitle] = useState(name);
  const [category, setCategory] = useState(above);
  const [tagsText, setTagsText] = useState(initialDoc.tags.join(", "));
  const [status, setStatus] = useState<DocStatus>(initialDoc.status);
  const [pinned, setPinned] = useState(initialDoc.pinned);
  const [restricted, setRestricted] = useState(initialDoc.restricted);
  const [content, setContent] = useState(initialDoc.content);
  const [summary, setSummary] = useState("");
  const [viewMode, setViewMode] = useState<"write" | "split" | "preview">("split");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const insertSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setContent((prev) => `${prev}${prev ? "\n" : ""}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const next = `${content.slice(0, start)}${snippet}${content.slice(end)}`;
    setContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + snippet.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const renamed = title.trim() !== name || category !== above;
    const parts = renamed ? joinPath(folderParts(category), title.trim()) : folder.parts;
    if (title.includes("/") && title.trim() !== name) {
      setError(new Error(t("Tên thư mục không được có dấu /.", "A folder name cannot contain /.")));
      return;
    }
    setSaving(true);
    setError(null);
    const tags = tagsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      if (renamed) onCheckMove(parts);
      const updated = await api<ProjectDocDetail>("PATCH", `/docs/${initialDoc.id}`, {
        title: parts.at(-1),
        category: parts.slice(0, -1).join("/"),
        tags,
        kind,
        content,
        status,
        pinned,
        restricted,
        summary: summary.trim(),
        version: initialDoc.version,
      });
      if (renamed && folder.folders.length) await onMoveInside(parts);
      toast(t("Đã lưu thư mục", "Folder saved"));
      onSaved(updated.doc.id);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const titleField = (
    <div className="form-field">
      <label htmlFor="doc-title">
        {t("Tên thư mục", "Folder name")} <span className="text-error">*</span>
      </label>
      <input
        id="doc-title"
        className="input"
        required
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
    </div>
  );
  const categoryField = (
    <FolderPicker label={t("Nằm trong", "Inside")} folders={folders} value={category} without={folder.parts.join("/")} disabled={saving} onChange={setCategory} />
  );
  const statusField = (
    <div className="form-field">
      <label htmlFor="doc-status">{t("Trạng thái", "Status")}</label>
      <Dropdown
        id="doc-status"
        value={status}
        options={(["published", "draft", "deprecated"] as const).map((value) => ({ value, label: docStatusMeta(value, t)[0] }))}
        onChange={(next) => setStatus(next as DocStatus)}
      />
    </div>
  );
  const tagsField = (
    <div className="form-field">
      <label htmlFor="doc-tags">Tags</label>
      <input
        id="doc-tags"
        className="input"
        value={tagsText}
        onChange={(e) => setTagsText(e.target.value)}
        placeholder="postgres, failover, dr"
      />
      <small className="text-[12px] text-muted">{t("Ngăn cách bằng dấu phẩy", "Separate with commas")}</small>
    </div>
  );
  const summaryField = (
    <div className="form-field">
      <label htmlFor="doc-summary">{t("Ghi chú phiên bản", "Revision summary")}</label>
      <input
        id="doc-summary"
        className="input"
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        maxLength={300}
        placeholder={t("vd: Cập nhật bước kiểm tra replica", "e.g. Updated replica verification step")}
      />
    </div>
  );
  const pinField = (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
      <input type="checkbox" className="checkbox mt-0.5" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{t("Ghim lên đầu", "Pin to top")}</span>
        <small className="text-[12px] text-muted">{t("Hiện cả ở Tổng quan dự án", "Also shown on the project overview")}</small>
      </span>
    </label>
  );
  const restrictField = (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
      <input type="checkbox" className="checkbox mt-0.5" checked={restricted} onChange={(e) => setRestricted(e.target.checked)} />
      <span className="flex flex-col gap-0.5">
        <span className="inline-flex items-center gap-1.5 font-medium"><Icon name="lock" size={13} />{t("Hạn chế người xem", "Restrict access")}</span>
        <small className="text-[12px] text-muted">{t("Chỉ Admin, Owner và BO xem được", "Only Admin, Owner and BO can view")}</small>
      </span>
    </label>
  );

  return (
    <Dialog
      dirty={title !== name || category !== above ||
        tagsText !== (initialDoc.tags.join(", ")) || status !== (initialDoc.status) ||
        pinned !== (initialDoc.pinned) || restricted !== (initialDoc.restricted) ||
        content !== (initialDoc.content) || !!summary}
      title={
        t("Thông tin thư mục", "Folder details")
      }
      onClose={onClose}
      className={kind === "file" ? "!w-[640px]" : "!w-[1080px]"}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <ErrorMessage error={error} />

        {kind === "file" ? (
          <>
            {titleField}
            {categoryField}
            <div className="form-field">
              <label htmlFor="doc-content">{t("Mô tả (không bắt buộc)", "Description (optional)")}</label>
              <textarea
                id="doc-content"
                className="input min-h-[72px] resize-y leading-relaxed"
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t("Thư mục này chứa gì, cần lưu ý gì…", "What this folder holds, what to watch for…")}
              />
            </div>
            {restrictField}
            <details open className="rounded-lg border border-border">
              <summary className="cursor-pointer px-3 py-2.5 text-[13px] font-medium">{t("Tùy chọn thêm", "More options")}</summary>
              <div className="flex flex-col gap-4 border-t border-border p-3">
                <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
                  {statusField}
                  {tagsField}
                </div>
                {summaryField}
                {pinField}
              </div>
            </details>
          </>
        ) : (
          <div className="grid gap-x-6 gap-y-4 md:grid-cols-[minmax(0,1fr)_272px]">
            <div className="flex min-w-0 flex-col gap-4">
              {titleField}
              <div className="form-field">
                <label htmlFor="doc-content">{t("Nội dung", "Content")}</label>
                <div className="overflow-hidden rounded-lg border border-border-strong bg-surface focus-within:border-accent">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-subtle/60 px-2 py-1.5">
                    <div className="flex flex-wrap items-center">
                      {viewMode !== "preview" && ([
                        ["H2", t("\n## Tiêu đề mục\n", "\n## Section title\n")],
                        ["B", t("**in đậm**", "**bold**")],
                        ["Code", t("\n```bash\n# Lệnh kiểm tra\n```\n", "\n```bash\n# Check command\n```\n")],
                        ["Checklist", t("\n- [ ] Bước 1\n- [ ] Bước 2\n", "\n- [ ] Step 1\n- [ ] Step 2\n")],
                        ["Table", t("\n| Thành phần | Giá trị |\n| --- | --- |\n| Service | |\n", "\n| Component | Value |\n| --- | --- |\n| Service | |\n")],
                        ["Callout", t("\n> Lưu ý quan trọng trước khi thực hiện.\n", "\n> Important note before you start.\n")],
                      ] as const).map(([label, snippet]) => (
                        <Button key={label} type="button" small variant="quiet" className="!px-2" onClick={() => insertSnippet(snippet)}>{label}</Button>
                      ))}
                    </div>
                    <div className="inline-flex rounded-md border border-border bg-subtle p-0.5 text-[12px]">
                      {([
                        ["write", t("Viết", "Write")],
                        ["split", t("Chia đôi", "Split")],
                        ["preview", t("Xem trước", "Preview")],
                      ] as const).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={viewMode === m}
                          onClick={() => setViewMode(m)}
                          className={`cursor-pointer rounded border-0 px-2 py-0.5 font-medium ${
                            viewMode === m ? "bg-surface text-text shadow-xs" : "bg-transparent text-muted hover:text-text"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={`grid h-[min(420px,50dvh)] min-h-[260px] ${viewMode === "split" ? "grid-cols-2 divide-x divide-border" : "grid-cols-1"}`}>
                    {viewMode !== "preview" && (
                      <textarea
                        id="doc-content"
                        ref={textareaRef}
                        className="mono size-full min-w-0 resize-none border-0 bg-transparent p-3 text-[12.5px] leading-relaxed outline-none"
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        placeholder={t("# Quy trình vận hành\n\n## 1. Kiểm tra trước khi thực hiện\n- [ ] Kiểm tra backup gần nhất", "# Operational Runbook\n\n## 1. Pre-checks\n- [ ] Verify latest backup")}
                      />
                    )}
                    {viewMode !== "write" && (
                      <div className="min-w-0 overflow-y-auto bg-subtle/30 p-3">
                        {content.trim() ? (
                          <MarkdownView content={content} />
                        ) : (
                          <p className="text-[12.5px] text-muted">{t("Bản xem trước hiện ở đây", "The preview appears here")}</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-4 md:border-l md:border-border md:pl-6">
              {categoryField}
              {statusField}
              {tagsField}
              {summaryField}
              <div className="flex flex-col gap-3 border-t border-border pt-4">
                {pinField}
                {restrictField}
              </div>
            </div>
          </div>
        )}

        <div className="form-actions flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t("Hủy", "Cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={saving || !title.trim()}>
            <Icon name="save" size={14} />
            {saving ? t("Đang lưu…", "Saving…") : t("Lưu thay đổi", "Save changes")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RevisionHistoryDialog({
  doc,
  canEdit,
  onClose,
  onRestored,
}: {
  doc: ProjectDocDetail["doc"];
  canEdit: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const t = useT();
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const { ask, confirmation } = useDocConfirmation();
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const query = useQuery({
    queryKey: ["project-doc-revisions", doc.id],
    queryFn: () => api<ProjectDocRevision[]>("GET", `/docs/${doc.id}/revisions`),
  });

  const revisions = query.data ?? [];
  const active = revisions.find((r) => r.version === selectedVersion) ?? revisions[0] ?? null;

  const diff = useMemo(() => {
    if (!active) return [];
    return diffLines(active.content, doc.content);
  }, [active, doc.content]);

  const restore = async (version: number) => {
    if (!(await ask(t(`Khôi phục tài liệu về phiên bản v${version}? Một phiên bản mới sẽ được tạo ra.`, `Restore document to version v${version}? A new revision will be created.`)))) {
      return;
    }
    setRestoring(true);
    setError(null);
    try {
      await api<ProjectDocDetail>("POST", `/docs/${doc.id}/revisions/${version}/restore`);
      toast(t(`Đã khôi phục phiên bản v${version}`, `Restored version v${version}`));
      onRestored();
    } catch (err) {
      setError(err);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Dialog title={t(`Lịch sử phiên bản — ${doc.title}`, `Revision history — ${doc.title}`)} onClose={onClose} className="!w-[960px]">
      {confirmation}
      <div className="flex flex-col gap-3">
        <ErrorMessage error={query.error ?? error} />
        {query.isPending ? (
          <Loading />
        ) : revisions.length === 0 ? (
          <Empty title={t("Chưa có lịch sử", "No revisions")} />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[240px_minmax(0,1fr)]">
            <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto pr-1">
              {revisions.map((rev) => {
                const isSelected = active?.version === rev.version;
                return (
                  <button
                    key={rev.id}
                    type="button"
                    onClick={() => setSelectedVersion(rev.version)}
                    className={`flex cursor-pointer flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors ${
                      isSelected ? "border-accent/60 bg-accent-soft/40" : "border-border/70 bg-subtle/40 hover:bg-subtle"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-text">v{rev.version}</span>
                      {rev.version === doc.version && <Status tone="ok">{t("Hiện tại", "Current")}</Status>}
                    </div>
                    <div className="truncate text-[11.5px] text-muted">{rev.summary || t("Cập nhật", "Update")}</div>
                    <div className="text-[11px] text-muted">
                      {rev.edited_by} · {ago(rev.created_at)}
                    </div>
                  </button>
                );
              })}
            </div>

            {active && (
              <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-subtle/25 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-text">
                      v{active.version}: {active.title}
                    </div>
                    <div className="text-[11.5px] text-muted">
                      {active.edited_by} · {dateTime(active.created_at)}
                      {active.summary ? ` · ${active.summary}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {active.version !== doc.version && (
                      <Button small variant="quiet" onClick={() => setShowDiff((v) => !v)}>
                        {showDiff ? t("Xem nội dung bản này", "View snapshot") : t("So sánh với bản hiện tại", "Diff vs current")}
                      </Button>
                    )}
                    {canEdit && active.version !== doc.version && (
                      <Button small variant="primary" disabled={restoring} onClick={() => void restore(active.version)}>
                        <Icon name="restore" size={13} />
                        {restoring ? t("Đang khôi phục…", "Restoring…") : t("Khôi phục bản này", "Restore")}
                      </Button>
                    )}
                  </div>
                </div>

                <div className="max-h-[50vh] overflow-y-auto rounded-md border border-border bg-surface p-3">
                  {showDiff && active.version !== doc.version ? (
                    <div className="mono text-[12px] leading-relaxed">
                      <div className="mb-2 text-[11px] font-sans text-muted">
                        {t(`So sánh v${active.version} (đỏ) → v${doc.version} hiện tại (xanh)`, `Diff v${active.version} (red) → current v${doc.version} (green)`)}
                      </div>
                      {diff.map((line, idx) => (
                        <div
                          key={idx}
                          className={`whitespace-pre-wrap px-2 py-0.5 ${
                            line.kind === "add"
                              ? "bg-ok/15 text-ok"
                              : line.kind === "del"
                                ? "bg-error/15 text-error"
                                : "text-muted"
                          }`}
                        >
                          {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
                          {line.text}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <MarkdownView content={active.content || t("(Trống)", "(Empty)")} />
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function WikiHubBindingDialog({
  projectId,
  binding,
  onClose,
  onSaved,
}: {
  projectId: string;
  binding: ProjectWikiHubBinding;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const [spaceKey, setSpaceKey] = useState(binding.space_key);
  const [rootPageId, setRootPageId] = useState(binding.root_page_id);
  const [pinnedPages, setPinnedPages] = useState<WikiHubPinnedPage[]>(binding.pinned_pages);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const spacesQuery = useQuery({
    queryKey: ["wikihub-spaces"],
    queryFn: () => api<WikiHubSpace[]>("GET", "/wikihub/spaces"),
  });

  const pagesQuery = useQuery({
    queryKey: ["wikihub-space-pages-preview", projectId, spaceKey],
    queryFn: () =>
      api<WikiHubPageList>("GET", `/projects/${projectId}/wikihub/pages?space_key=${encodeURIComponent(spaceKey)}`),
    enabled: !!spaceKey,
  });

  const spaces = spacesQuery.data ?? [];
  const spacePages = pagesQuery.data?.pages ?? [];
  const selectedSpace = spaces.find((s) => s.key === spaceKey);

  const togglePin = (page: WikiHubPageSummary) => {
    setPinnedPages((prev) => {
      if (prev.some((p) => p.id === page.id)) {
        return prev.filter((p) => p.id !== page.id);
      }
      if (prev.length >= 30) return prev;
      return [...prev, { id: page.id, space_key: page.space_key, slug: page.slug, title: page.title }];
    });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const rootPage = spacePages.find((p) => p.id === rootPageId);
    try {
      await api<ProjectWikiHubBinding>("PUT", `/projects/${projectId}/wikihub`, {
        space_key: spaceKey,
        space_name: selectedSpace?.name ?? (spaceKey === binding.space_key ? binding.space_name : spaceKey),
        root_page_id: spaceKey ? rootPageId : "",
        root_page_title: spaceKey
          ? (rootPage?.title ?? (rootPageId === binding.root_page_id ? binding.root_page_title : ""))
          : "",
        pinned_pages: pinnedPages,
      });
      toast(t("Đã cập nhật liên kết WikiHub cho dự án", "Project WikiHub link updated"));
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog draft={pinnedPages} title={t("Liên kết WikiHub Space cho dự án", "Link WikiHub Space to project")} onClose={onClose} className="!w-[680px]">
      <form className="flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        <ErrorMessage error={spacesQuery.error ?? pagesQuery.error ?? error} />

        <div className="form-field">
          <label htmlFor="wh-bind-space">{t("WikiHub Space", "WikiHub Space")}</label>
          {spacesQuery.isPending ? (
            <Loading />
          ) : (
            <select
              id="wh-bind-space"
              className="input"
              value={spaceKey}
              onChange={(e) => {
                setSpaceKey(e.target.value);
                setRootPageId("");
              }}
            >
              <option value="">{t("— Không liên kết Space —", "— Unlinked —")}</option>
              {spaces.map((s) => (
                <option key={s.id} value={s.key}>
                  {s.key} — {s.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {spaceKey && (
          <div className="form-field">
            <label htmlFor="wh-bind-root">
              {t("Trang gốc / Thư mục con (tùy chọn — bỏ trống để lấy toàn bộ Space)", "Root page / Subtree (optional — blank for entire Space)")}
            </label>
            <select
              id="wh-bind-root"
              className="input"
              value={rootPageId}
              onChange={(e) => setRootPageId(e.target.value)}
            >
              <option value="">{t("Toàn bộ Space", "Entire Space")}</option>
              {spacePages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
        )}

        {spaceKey && spacePages.length > 0 && (
          <div className="form-field">
            <label>{t(`Ghim trang quan trọng (${pinnedPages.length}/30)`, `Pin important pages (${pinnedPages.length}/30)`)}</label>
            <div className="max-h-[200px] overflow-y-auto rounded-lg border border-border bg-subtle/30 p-2">
              <div className="flex flex-col gap-1">
                {spacePages.map((page) => {
                  const checked = pinnedPages.some((p) => p.id === page.id);
                  return (
                    <label key={page.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[12.5px] hover:bg-subtle">
                      <input type="checkbox" className="checkbox" checked={checked} onChange={() => togglePin(page)} />
                      <span className="min-w-0 flex-1 truncate">{page.title}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose}>
            {t("Hủy", "Cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            <Icon name="save" size={14} />
            {saving ? t("Đang lưu…", "Saving…") : t("Lưu liên kết", "Save link")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function CreateWikiHubPageDialog({
  projectId,
  binding,
  pages,
  onClose,
  onCreated,
}: {
  projectId: string;
  binding: ProjectWikiHubBinding;
  pages: WikiHubPageSummary[];
  onClose: () => void;
  onCreated: (created: CreatedWikiHubPage) => void;
}) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [parentId, setParentId] = useState(binding.root_page_id || "");
  const [markdown, setMarkdown] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const created = await api<CreatedWikiHubPage>("POST", `/projects/${projectId}/wikihub/pages`, {
        title: title.trim(),
        parent_id: parentId || null,
        content_markdown: markdown,
      });
      toast(t(`Đã tạo trang "${created.title}" trên WikiHub`, `Created "${created.title}" on WikiHub`));
      onCreated(created);
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog title={t(`Tạo trang mới trên WikiHub (${binding.space_key})`, `Create new WikiHub page (${binding.space_key})`)} onClose={onClose} className="!w-[700px]">
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        <ErrorMessage error={error} />

        <div className="form-field">
          <label htmlFor="wh-new-title">
            {t("Tiêu đề trang", "Page title")} <span className="text-error">*</span>
          </label>
          <input
            id="wh-new-title"
            className="input"
            required
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("vd: Hướng dẫn xử lý cảnh báo Disk Full", "e.g. Disk Full alert runbook")}
          />
        </div>

        <div className="form-field">
          <label htmlFor="wh-new-parent">{t("Trang cha (tùy chọn)", "Parent page (optional)")}</label>
          <select id="wh-new-parent" className="input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{binding.root_page_title ? `${t("Mặc định:", "Default:")} ${binding.root_page_title}` : t("Gốc của Space", "Space root")}</option>
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor="wh-new-md">{t("Nội dung ban đầu (Markdown)", "Initial content (Markdown)")}</label>
          <textarea
            id="wh-new-md"
            className="input mono min-h-[220px] resize-y !text-[12.5px]"
            value={markdown}
            onChange={(e) => setMarkdown(e.target.value)}
            placeholder={t("# Mục đích\n\n## Các bước thực hiện\n- Bước 1\n- Bước 2", "# Purpose\n\n## Steps\n- Step 1\n- Step 2")}
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose}>
            {t("Hủy", "Cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={creating || !title.trim()}>
            <Icon name="plus" size={14} />
            {creating ? t("Đang tạo…", "Creating…") : t("Tạo trang trên WikiHub", "Create on WikiHub")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

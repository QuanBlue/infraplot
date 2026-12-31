import { contactAccount, personDetail, personLabel } from "../lib/people";
import { useTableOptions } from "../components/TableOptions";
import { useTableQuery } from "../lib/tableQuery";
import { ProfileHover } from "../components/ProfileCard";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import { type Saved, useContacts, useProjects, useRefresh, useTrashedProjects } from "../api/queries";
import type { Contact, NewProject, Project, ProjectRow, TrashedProjectRow } from "../api/types";
import { CompletenessLabel, useCompletenessScores } from "../components/Completeness";
import { Icon } from "../components/Icon";
import { Picker } from "../components/Picker";
import { ProjectIcon } from "../components/ProjectIcon";
import { TreeAvatar, TreeBranch, TreeCount, TreeToggle } from "../components/ProjectTree";
import { SearchInput } from "../components/SearchInput";
import { toast } from "../components/toast";
import { Button, Dialog, Dropdown, Empty, ErrorMessage, Field, Form, IconButton, Loaded, Pagination, Panel, SortTh, Status, TextField, usePagination, useSort } from "../components/ui";
import { date, dateTime, matches } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { useMe } from "../me";

type ProjectView = "active" | "archived" | "trash";

function daysRemaining(purgeAt: string): number {
  const diffMs = new Date(purgeAt).getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
}

export function Projects() {
  const { lang, t } = useI18n();
  const { can, canManageProject, canPurgeProject, hasProjectOwner } = useMe();
  const navigate = useNavigate();
  const projects = useProjects();
  const trashed = useTrashedProjects();
  const scores = useCompletenessScores();
  const refresh = useRefresh();
  const [params, setParams] = useSearchParams();
  const [groupByCategory, setGroupByCategory] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editingCategoryProject, setEditingCategoryProject] = useState<ProjectRow | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<unknown>(null);
  const [purgingProject, setPurgingProject] = useState<TrashedProjectRow | null>(null);
  const [purgeConfirmCode, setPurgeConfirmCode] = useState("");
  const [purgingBusy, setPurgingBusy] = useState(false);
  const [purgeError, setPurgeError] = useState<unknown>(null);
  const editable = can("projects.edit");
  const trashList = trashed.data ?? [];
  const trashCount = trashList.length;
  const showTrash = canPurgeProject || hasProjectOwner || trashCount > 0;
  const viewParam = params.get("view");
  const view: ProjectView =
    viewParam === "trash" && showTrash ? "trash" : viewParam === "archived" ? "archived" : "active";
  const archived = view === "archived";
  const setView = (next: ProjectView) => {
    const updated = new URLSearchParams(params);
    if (next === "active") updated.delete("view");
    else updated.set("view", next);
    updated.delete("projects.page");
    setParams(updated, { replace: true });
    setRestoreError(null);
  };

  const allInMode = (projects.data ?? []).filter((project) => project.archived === archived);
  const categories = useMemo(
    () =>
      [...new Set((projects.data ?? []).map((p) => p.category?.trim()).filter((c): c is string => !!c))].sort((a, b) =>
        a.localeCompare(b, lang),
      ),
    [projects.data, lang],
  );

  const state = useTableQuery("projects.", { q: null, category: projects.data ? ["__none__", ...categories] : null },
    ["name", "code", "category", "servers", "domains", "owner", "bo", "maps", "completeness", "updated_at"], { key: "name", dir: "asc" });
  const { q: query, category: categoryFilter } = state.values;
  const setQuery = (q: string) => state.update({ q });
  const setCategoryFilter = (category: string) => state.update({ category });
  const found = allInMode.filter((project) => {
    if (categoryFilter === "__none__" && project.category?.trim()) return false;
    if (categoryFilter && categoryFilter !== "__none__" && project.category?.trim() !== categoryFilter) return false;
    return matches(query, project.name, project.code, project.category, project.owner, project.pm, project.bo, project.app_bo, project.project_dev, project.deploy_dev,
      project.owner_account, project.pm_account, project.bo_account, project.app_bo_account, project.project_dev_account, project.deploy_dev_account);
  });

  const { sorted, sort, toggle: toggleSort } = useSort(
    found,
    (project, key: "name" | "code" | "category" | "servers" | "domains" | "owner" | "bo" | "maps" | "completeness" | "updated_at") => {
      if (key === "completeness") {
        const score = scores.data?.[project.id];
        return score?.score == null ? null : score.missing;
      }
      if (key === "owner" || key === "bo") return personLabel(project[`${key}_account`], project[key]);
      return project[key];
    },
    { key: "name", dir: "asc" },
    state.control,
  );
  const paged = usePagination(sorted, 25, state.pagination);

  const grouped = useMemo(() => {
    const map = new Map<string, { key: string; label: string; uncategorized: boolean; items: ProjectRow[] }>();
    for (const p of sorted) {
      const cat = p.category?.trim() || "";
      const key = cat;
      const existing = map.get(key);
      if (existing) existing.items.push(p);
      else {
        map.set(key, {
          key,
          label: cat || t("Chưa phân loại", "Uncategorized"),
          uncategorized: !cat,
          items: [p],
        });
      }
    }
    return [...map.values()].sort(
      (a, b) => Number(a.uncategorized) - Number(b.uncategorized) || a.label.localeCompare(b.label, lang, { numeric: true, sensitivity: "base" }),
    );
  }, [sorted, lang, t]);

  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const foundTrashed = trashList.filter((project) =>
    matches(query, project.name, project.code, project.category, project.owner, project.bo, project.owner_account, project.bo_account, project.deleted_by_name, project.deleted_by_email, project.deleted_by_account),
  );

  const useGroups = view !== "trash" && groupByCategory && categories.length > 0 && !categoryFilter;

  const sortColumns = {
    name: t("Dự án", "Project"), code: t("Mã", "Code"), category: t("Nhóm", "Group"),
    servers: "Servers", domains: t("Tên miền", "Domains"), owner: "Owner", bo: "BO",
    maps: t("Server map", "Server maps"), completeness: t("Thông tin", "Details"),
    updated_at: t("Cập nhật", "Updated"),
  };
  const options = useTableOptions("projects", {
    code: sortColumns.code, ...(!useGroups ? { category: sortColumns.category } : {}),
    servers: sortColumns.servers, domains: sortColumns.domains, owner: sortColumns.owner, bo: sortColumns.bo,
    ...(!useGroups ? { maps: sortColumns.maps } : {}),
    // Archived projects are not checked.
    ...(!archived ? { completeness: sortColumns.completeness } : {}),
    updated_at: sortColumns.updated_at,
  }, state);
  const showTreeActions = editable || found.some((project) => canManageProject(project.id));
  const renderCounts = (servers: number, domains: number, projects?: number) => (
    <div className="project-tree-counts">
      {projects === undefined ? <span aria-hidden="true" /> : (
        <TreeCount icon="folder" value={projects} label={t(`${projects} dự án`, `${projects} ${projects === 1 ? "project" : "projects"}`)} />
      )}
      {options.show("servers") && (
        <TreeCount icon="server" value={servers} label={t(`${servers} server`, `${servers} ${servers === 1 ? "server" : "servers"}`)} />
      )}
      {options.show("domains") && (
        <TreeCount icon="globe" value={domains} label={t(`${domains} tên miền`, `${domains} ${domains === 1 ? "domain" : "domains"}`)} />
      )}
    </div>
  );
  const renderOwner = (project: ProjectRow) => <>
    {project.owner ? <ProfileHover contactId={project.owner_id} projectId={project.id} name={project.owner} account={project.owner_account} /> : <Status tone="warn">{t("Chưa có", "Unassigned")}</Status>}
    {project.pm && <div className="truncate text-[12px] text-muted">PM · <ProfileHover contactId={project.pm_id} projectId={project.id} name={project.pm} account={project.pm_account} /></div>}
  </>;
  const renderBo = (project: ProjectRow) => (
    <div className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex w-[62px] flex-none justify-center rounded-md border border-accent/25 bg-accent-soft px-1.5 py-[1px] text-[11px] font-semibold tracking-wide text-accent">
          {t("Hạ tầng", "Infra")}
        </span>
        <span className="min-w-0 truncate">
          {project.bo ? (
            <ProfileHover contactId={project.bo_id} projectId={project.id} name={project.bo} account={project.bo_account} />
          ) : (
            <Status tone="warn">{t("Chưa có", "Unassigned")}</Status>
          )}
        </span>
      </div>
      {project.app_bo && (
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex w-[62px] flex-none justify-center rounded-md border border-border-strong bg-subtle px-1.5 py-[1px] text-[11px] font-semibold tracking-wide text-text">
            {t("Ứng dụng", "App")}
          </span>
          <span className="min-w-0 truncate">
            <ProfileHover contactId={project.app_bo_id} projectId={project.id} name={project.app_bo} account={project.app_bo_account} />
          </span>
        </div>
      )}
      {project.project_dev && (
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex w-[62px] flex-none justify-center rounded-md border border-border bg-subtle px-1.5 py-[1px] text-[11px] font-semibold tracking-wide text-muted">
            Dev
          </span>
          <span className="min-w-0 truncate">
            <ProfileHover contactId={project.project_dev_id} projectId={project.id} name={project.project_dev} account={project.project_dev_account} />
          </span>
        </div>
      )}
      {project.deploy_dev && (
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex w-[62px] flex-none justify-center rounded-md border border-border bg-subtle px-1.5 py-[1px] text-[11px] font-semibold tracking-wide text-muted">
            {t("Triển khai", "Deploy")}
          </span>
          <span className="min-w-0 truncate">
            <ProfileHover contactId={project.deploy_dev_id} projectId={project.id} name={project.deploy_dev} account={project.deploy_dev_account} />
          </span>
        </div>
      )}
    </div>
  );
  // The tree lines these up in columns named once at the top. Dev, deploy and maps are in the list view and on the project.
  const treePeople = [
    ...(options.show("owner") ? [["Owner", "owner"], ["PM", "pm"]] as const : []),
    ...(options.show("bo") ? [[t("BO hạ tầng", "Infra BO"), "bo"], [t("BO ứng dụng", "App BO"), "app_bo"]] as const : []),
  ];
  const treeFacts = [...treePeople.map(([label]) => label), ...(options.show("updated_at") ? [sortColumns.updated_at] : [])];
  const renderFacts = (project: ProjectRow) => treeFacts.length > 0 && (
    <div className="project-tree-facts">
      {treePeople.map(([label, key]) => {
        const name = project[key];
        const required = key === "owner" || key === "bo";
        return (
          <span key={key} className={`project-tree-fact${name || required ? "" : " is-empty"}`}>
            <span className="project-tree-fact-label">{label}</span>
            <span className="project-tree-fact-value">
              {name
                ? <ProfileHover contactId={project[`${key}_id`]} projectId={project.id} name={name} account={project[`${key}_account`]} />
                : required ? <Status tone="warn">{t("Chưa có", "Unassigned")}</Status> : <span className="text-muted">—</span>}
            </span>
          </span>
        );
      })}
      {options.show("updated_at") && (
        <span className="project-tree-fact is-date">
          <span className="project-tree-fact-label">{sortColumns.updated_at}</span>
          <span className="project-tree-fact-value text-muted">{date(project.updated_at)}</span>
        </span>
      )}
    </div>
  );
  const renderMaps = (project: ProjectRow) =>
    project.maps ? (
      t(`${project.maps} sơ đồ`, `${project.maps} ${project.maps === 1 ? "map" : "maps"}`)
    ) : (
      <span className="text-muted">{t("Chưa vẽ", "None")}</span>
    );
  const renderDetails = (project: ProjectRow) => (
    scores.data?.[project.id] && (
      <Link to={`/projects/${project.id}?missing=1`} className="!no-underline">
        <CompletenessLabel summary={scores.data[project.id]} />
      </Link>
    )
  );
  const renderActions = (project: ProjectRow, showCategoryAction: boolean) => (
    canManageProject(project.id) && (
      <div className="inline-flex items-center gap-0.5">
        {showCategoryAction && (
          <IconButton
            label={t("Đổi nhóm / phân loại", "Change group / category")}
            onClick={() => setEditingCategoryProject(project)}
          >
            <Icon name="layers" size={13} />
          </IconButton>
        )}
        <IconButton
          label={t(`Cài đặt ${project.name}`, `${project.name} settings`)}
          onClick={() => navigate(`/projects/${project.id}?tab=settings`)}
        >
          <Icon name="gear" size={14} />
        </IconButton>
      </div>
    )
  );
  const renderProjectRow = (project: ProjectRow) => (
    <tr
      key={project.id}
      data-href=""
      onClick={() => navigate(`/projects/${project.id}`)}
      className="bg-surface hover:bg-hover"
    >
      <th title={project.name} className="!py-2.5">
        <Link
          to={`/projects/${project.id}`}
          className="flex items-center gap-2.5 !no-underline"
        >
          <ProjectIcon project={project} size="md" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-text hover:text-accent">{project.name}</span>
            {project.summary && <span className="block truncate text-[12px] font-normal text-muted">{project.summary}</span>}
          </span>
        </Link>
      </th>
      {options.show("code") && <td className="mono">{project.code}</td>}
      {options.show("completeness") && <td onClick={(event) => event.stopPropagation()}>{renderDetails(project)}</td>}
      {options.show("category") && (
        <td onClick={(e) => e.stopPropagation()}>
          {canManageProject(project.id) ? (
            <button
              type="button"
              onClick={() => setEditingCategoryProject(project)}
              title={t("Bấm để đổi nhóm / phân loại", "Click to change group / category")}
              className={`cursor-pointer rounded-md border px-2 py-0.5 text-[12px] transition-colors ${
                project.category
                  ? "border-border bg-subtle text-text hover:border-accent hover:text-accent"
                  : "border-dashed border-border bg-transparent text-muted hover:border-accent hover:text-accent"
              }`}
            >
              {project.category || t("+ Phân loại", "+ Group")}
            </button>
          ) : project.category ? (
            <span className="tag">{project.category}</span>
          ) : (
            <span className="text-muted">—</span>
          )}
        </td>
      )}
      {options.show("servers") && <td>{project.servers}</td>}
      {options.show("domains") && <td>{project.domains}</td>}
      {options.show("owner") && <td>{renderOwner(project)}</td>}
      {options.show("bo") && <td className="leading-snug">{renderBo(project)}</td>}
      {options.show("maps") && <td>{renderMaps(project)}</td>}
      {options.show("updated_at") && <td>{date(project.updated_at)}</td>}
      <td className="!px-1 text-right" onClick={(event) => event.stopPropagation()}>{renderActions(project, false)}</td>
    </tr>
  );

  return (
    <Panel className="panel--fill !gap-4 !px-6 !py-5 max-sm:!px-3">
      <div className="cluster flex-wrap">
        <h1 className="flex-1 whitespace-nowrap">{t("Dự án", "Projects")}</h1>
        {view !== "trash" && options.menu}
        <SearchInput
          className="!w-auto min-w-[130px] max-w-[220px] flex-[1_1_130px]"
          aria-label={t("Lọc dự án", "Filter projects")}
          placeholder={t("Tên, mã, nhóm hoặc owner", "Name, code, group, or owner")}
          value={query}
          onSearch={(q) => state.update({ q })}
        />
        {view !== "trash" && categories.length > 0 && (
          <div className="w-[160px] max-sm:w-[145px]">
            <Dropdown
              aria-label={t("Lọc theo nhóm dự án", "Filter by project group")}
              value={categoryFilter}
              options={[
                { value: "", label: t("Mọi nhóm dự án", "All groups") },
                ...categories.map((c) => ({ value: c, label: c })),
                { value: "__none__", label: t("Chưa phân loại", "Uncategorized") },
              ]}
              onChange={(next) => {
                setCategoryFilter(next);
              }}
            />
          </div>
        )}
        {view !== "trash" && categories.length > 0 && !categoryFilter && (
          <div
            role="group"
            aria-label={t("Chế độ hiển thị", "View mode")}
            className="inline-flex h-9 items-center rounded-md border border-border bg-subtle p-0.5 text-[12.5px]"
          >
            <button
              type="button"
              onClick={() => setGroupByCategory(false)}
              className={`inline-flex h-full cursor-pointer items-center gap-1.5 rounded-md border-0 px-2.5 font-medium transition-colors ${
                !groupByCategory ? "bg-surface text-text shadow-xs" : "bg-transparent text-muted hover:text-text"
              }`}
            >
              {t("Danh sách", "List")}
            </button>
            <button
              type="button"
              onClick={() => setGroupByCategory(true)}
              className={`inline-flex h-full cursor-pointer items-center gap-1.5 rounded-md border-0 px-2.5 font-medium transition-colors ${
                groupByCategory ? "bg-surface text-text shadow-xs" : "bg-transparent text-muted hover:text-text"
              }`}
            >
              <Icon name="layers" size={13} />
              {t("Theo nhóm", "Grouped")}
            </button>
          </div>
        )}
        {useGroups && (
          <div className="w-[140px] max-sm:w-[145px]">
            <Dropdown
              aria-label={t("Sắp xếp dự án", "Sort projects")}
              value={sort ? `${sort.key}:${sort.dir}` : ""}
              options={[
                { value: "", label: t("Sắp xếp dự án", "Sort projects") },
                ...Object.entries(sortColumns)
                  .filter(([key]) => key === "name" || options.show(key))
                  .flatMap(([key, label]) => [
                    { value: `${key}:asc`, label: `${label} ↑` },
                    { value: `${key}:desc`, label: `${label} ↓` },
                  ]),
              ]}
              onChange={(value) => {
                const [key, dir] = value.split(":") as [keyof typeof sortColumns, "asc" | "desc"];
                state.control.onSort(value ? { key, dir } : null);
              }}
            />
          </div>
        )}
        <Button active={archived} onClick={() => setView(archived ? "active" : "archived")}>
          {t("Đã lưu trữ", "Archived")}
        </Button>
        {showTrash && (
          <Button active={view === "trash"} onClick={() => setView(view === "trash" ? "active" : "trash")}>
            <Icon name="trash" size={14} />
            {t("Thùng rác", "Trash")}
            {trashCount > 0 && <span className="proj-count-pill ml-1">{trashCount}</span>}
          </Button>
        )}
        {editable && (
          <Button variant="primary" onClick={() => setParams(next => { next.set("new", ""); return next; })}>
            <Icon name="plus" size={14} />
            {t("Tạo dự án", "New project")}
          </Button>
        )}
      </div>

      {view === "trash" ? (
        <Loaded query={trashed} skeleton="table">
          {() => (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <div className="notice">
                <Icon name="info" size={16} />
                <span>
                  {t(
                    "Các dự án trong thùng rác được giữ trong 30 ngày để bạn khôi phục nếu lỡ xóa nhầm, sau đó hệ thống sẽ tự động xóa vĩnh viễn cùng toàn bộ server, sơ đồ và tên miền thuộc dự án.",
                    "Deleted projects stay in Trash for 30 days so you can recover them if removed by mistake, then they are permanently deleted along with their servers, maps, and domains.",
                  )}
                </span>
              </div>
              <ErrorMessage error={restoreError} />
              {!foundTrashed.length ? (
                query ? (
                  <Empty title={t("Không có dự án nào trong thùng rác khớp bộ lọc", "No matching projects in Trash")}>
                    <Button onClick={() => setQuery("")}>{t("Xóa bộ lọc", "Clear filter")}</Button>
                  </Empty>
                ) : (
                  <Empty title={t("Thùng rác đang trống", "Trash is empty")}>
                    {t("Các dự án đã xóa sẽ hiện ở đây và có thể khôi phục trong vòng 30 ngày.", "Deleted projects appear here and can be restored within 30 days.")}
                  </Empty>
                )
              ) : (
                <div className="table-scroll">
                  <table className="table min-w-[960px]">
                    <thead>
                      <tr>
                        <th className="w-[24%]">{t("Dự án", "Project")}</th>
                        <th className="w-[12%]">{t("Mã", "Code")}</th>
                        <th className="w-[16%]">{t("Tài nguyên", "Resources")}</th>
                        <th className="w-[16%]">{t("Người xóa", "Deleted by")}</th>
                        <th className="w-[12%]">{t("Ngày xóa", "Deleted")}</th>
                        <th className="w-[10%]">{t("Còn lại", "Remaining")}</th>
                        <th className="w-[190px] text-right">{t("Thao tác", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {foundTrashed.map((project) => {
                        const left = daysRemaining(project.purge_at);
                        return (
                          <tr key={project.id} className="bg-surface">
                            <th title={project.name} className="!py-2.5">
                              <div className="flex items-center gap-2.5">
                                <ProjectIcon project={project} size="md" />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-medium text-text">{project.name}</span>
                                  {project.summary && (
                                    <span className="block truncate text-[12px] font-normal text-muted">{project.summary}</span>
                                  )}
                                </span>
                              </div>
                            </th>
                            <td className="mono">{project.code}</td>
                            <td className="text-[12.5px] text-muted">
                              {t(
                                `${project.servers} server · ${project.domains} tên miền · ${project.maps} sơ đồ`,
                                `${project.servers} ${project.servers === 1 ? "server" : "servers"} · ${project.domains} ${project.domains === 1 ? "domain" : "domains"} · ${project.maps} ${project.maps === 1 ? "map" : "maps"}`,
                              )}
                            </td>
                            <td className="text-[12.5px]" title={project.deleted_by_email ?? undefined}>
                              <ProfileHover userId={project.deleted_by} name={project.deleted_by_name || project.deleted_by_email} account={project.deleted_by_account} />
                            </td>
                            <td title={dateTime(project.deleted_at)}>{date(project.deleted_at)}</td>
                            <td title={t(`Tự xóa lúc ${dateTime(project.purge_at)}`, `Purges at ${dateTime(project.purge_at)}`)}>
                              <Status tone={left <= 7 ? "warn" : "off"}>
                                {left > 0
                                  ? t(`Còn ${left} ngày`, `${left}d left`)
                                  : t("< 1 ngày", "< 1d left")}
                              </Status>
                            </td>
                            <td className="text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  small
                                  variant="primary"
                                  disabled={restoringId === project.id}
                                  onClick={async () => {
                                    setRestoringId(project.id);
                                    setRestoreError(null);
                                    try {
                                      await api<Project>("POST", `/projects/${project.id}/restore`);
                                      await refresh();
                                      toast(t(`Đã khôi phục dự án ${project.name}`, `Restored project ${project.name}`));
                                    } catch (err) {
                                      setRestoreError(err);
                                    } finally {
                                      setRestoringId(null);
                                    }
                                  }}
                                >
                                  <Icon name="restore" size={13} />
                                  {restoringId === project.id ? t("Đang khôi phục…", "Restoring…") : t("Khôi phục", "Restore")}
                                </Button>
                                {canPurgeProject && (
                                  <Button
                                    small
                                    variant="danger"
                                    onClick={() => {
                                      setPurgingProject(project);
                                      setPurgeConfirmCode("");
                                      setPurgeError(null);
                                    }}
                                  >
                                    <Icon name="trash" size={13} />
                                    {t("Xóa hẳn", "Purge")}
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Loaded>
      ) : (
      <Loaded query={projects} skeleton="table">
        {() => {
          if (!found.length) {
            return query || categoryFilter ? (
              <Empty title={t("Không có dự án nào khớp", "No matching projects")}>
                <Button onClick={() => state.update({ q: "", category: "" })}>{t("Xóa bộ lọc", "Clear filters")}</Button>
              </Empty>
            ) : (
              <Empty title={archived ? t("Không có dự án nào đã lưu trữ", "No archived projects") : t("Chưa có dự án nào", "No projects yet")}>
                {!archived &&
                  (editable
                    ? t("Mỗi server thuộc một dự án, nên hãy tạo dự án trước.", "Every server belongs to a project, so create a project first.")
                    : t("Nhờ nhóm IT thêm bạn vào dự án cần xem.", "Ask IT to add you to the projects you need."))}
              </Empty>
            );
          }

          if (useGroups) {
            return (
              <div className="table-scroll project-tree-scroll">
                {treeFacts.length > 0 && (
                  <div className="project-tree project-tree-row project-tree-head" aria-hidden="true">
                    <span>{t("Nhóm / Dự án", "Group / Project")}</span>
                    <div className="project-tree-facts">
                      {treeFacts.map((label, index) => (
                        <span key={label} className={`project-tree-fact${index === treePeople.length ? " is-date" : ""}`}>{label}</span>
                      ))}
                    </div>
                    <div className="project-tree-counts"><span /><span>{options.show("servers") && sortColumns.servers}</span><span>{options.show("domains") && sortColumns.domains}</span></div>
                    {showTreeActions && <div className="project-tree-actions" />}
                  </div>
                )}
                <ul className={`project-tree project-tree-list ${options.className}`} aria-label={t("Nhóm dự án", "Project groups")}>
                  {grouped.map((group) => {
                    const open = !collapsed.has(group.key);
                    const totalServers = group.items.reduce((sum, project) => sum + project.servers, 0);
                    const totalDomains = group.items.reduce((sum, project) => sum + project.domains, 0);
                    return (
                      <li key={group.key}>
                        <div className="project-tree-row">
                          <TreeToggle open={open} onClick={() => toggleGroup(group.key)}>
                            <TreeAvatar name={group.label} />
                            <span className="project-tree-name" title={group.label}>{group.label}</span>
                          </TreeToggle>
                          {renderCounts(totalServers, totalDomains, group.items.length)}
                          {showTreeActions && <div className="project-tree-actions">
                            {!group.uncategorized && editable && (
                              <IconButton small label={t(`Đổi tên nhóm ${group.label}`, `Rename group ${group.label}`)}
                                onClick={() => setRenamingGroup(group.label)}>
                                <Icon name="edit" size={12} />
                              </IconButton>
                            )}
                          </div>}
                        </div>
                        {open && (
                          <ul aria-label={group.label}>
                            {group.items.map((project, index) => (
                              <li key={project.id} className="project-tree-row project-tree-row--child">
                                <TreeBranch last={index === group.items.length - 1} />
                                <Link to={`/projects/${project.id}`} className="project-tree-identity font-medium text-text no-underline hover:text-accent">
                                  <ProjectIcon project={project} size="sm" />
                                  <span className="project-tree-name" title={project.name}>{project.name}</span>
                                </Link>
                                {renderCounts(project.servers, project.domains)}
                                {showTreeActions && <div className="project-tree-actions">{renderActions(project, true)}</div>}
                                {(options.show("code") || (options.show("completeness") && scores.data?.[project.id])) && (
                                  <div className="project-tree-sub">
                                    {options.show("code") && <span className="project-tree-code mono" title={project.code}>{project.code}</span>}
                                    {options.show("completeness") && renderDetails(project)}
                                  </div>
                                )}
                                {renderFacts(project)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          }

          return (
            <>
              <div className="table-scroll">
                <table style={options.style} className={`table [--column-room:122px] min-w-[1380px] ${options.className}`}>
                  <thead>
                    <tr>
                      <SortTh col="name" sort={sort} onSort={toggleSort} className="w-[18%]">{t("Dự án", "Project")}</SortTh>
                      {options.show("code") && <SortTh col="code" sort={sort} onSort={toggleSort} className="w-[9%]">{t("Mã", "Code")}</SortTh>}
                      {options.show("completeness") && <SortTh col="completeness" sort={sort} onSort={toggleSort} className="w-[148px]">{t("Thông tin", "Details")}</SortTh>}
                      {options.show("category") && <SortTh col="category" sort={sort} onSort={toggleSort} className="w-[10%]">{t("Nhóm", "Group")}</SortTh>}
                      {options.show("servers") && <SortTh col="servers" sort={sort} onSort={toggleSort} className="w-[92px]">{t("Server", "Servers")}</SortTh>}
                      {options.show("domains") && <SortTh col="domains" sort={sort} onSort={toggleSort} className="w-[96px]">{t("Tên miền", "Domains")}</SortTh>}
                      {options.show("owner") && <SortTh col="owner" sort={sort} onSort={toggleSort} className="col-flex w-[11%]">Owner</SortTh>}
                      {options.show("bo") && <SortTh col="bo" sort={sort} onSort={toggleSort} className="col-flex">BO</SortTh>}
                      {options.show("maps") && <SortTh col="maps" sort={sort} onSort={toggleSort} className="w-[124px]">{t("Server map", "Server maps")}</SortTh>}
                      {options.show("updated_at") && <SortTh col="updated_at" sort={sort} onSort={toggleSort} className="w-[98px]">{t("Cập nhật", "Updated")}</SortTh>}
                      <th className="w-[44px]" aria-label={t("Cài đặt", "Settings")} />
                    </tr>
                  </thead>
                  <tbody>{paged.items.map((project) => renderProjectRow(project))}</tbody>
                </table>
              </div>
              <Pagination
                page={paged.page}
                pages={paged.pages}
                pageSize={paged.pageSize}
                total={paged.total}
                start={paged.start}
                end={paged.end}
                onPage={paged.setPage}
                onPageSize={paged.setPageSize}
                unit={t("dự án", "projects")}
              />
            </>
          );
        }}
      </Loaded>
      )}

      {purgingProject && (
        <Dialog dirty={false}
          title={t(`Xóa vĩnh viễn ${purgingProject.name}?`, `Permanently delete ${purgingProject.name}?`)}
          onClose={() => !purgingBusy && setPurgingProject(null)}
        >
          <form
            className="flex flex-col gap-3.5"
            onSubmit={async (event) => {
              event.preventDefault();
              if (purgeConfirmCode.trim() !== purgingProject.code) return;
              setPurgingBusy(true);
              setPurgeError(null);
              try {
                await api("DELETE", `/projects/${purgingProject.id}/permanent`);
                await refresh();
                toast(t(`Đã xóa vĩnh viễn dự án ${purgingProject.name}`, `Permanently deleted ${purgingProject.name}`));
                setPurgingProject(null);
              } catch (err) {
                setPurgeError(err);
              } finally {
                setPurgingBusy(false);
              }
            }}
          >
            <ErrorMessage error={purgeError} />
            <p className="text-[13px] text-muted">
              {t(
                "Hành động này không thể hoàn tác. Toàn bộ server, credentials, sơ đồ, tên miền, lỗ hổng và quy tắc tường lửa thuộc dự án này sẽ bị xóa vĩnh viễn; các IP đã cấp sẽ được thu hồi về IPAM.",
                "This action cannot be undone. All servers, credentials, maps, domains, vulnerabilities, and firewall rules in this project will be permanently deleted, and assigned IPs will be released back to IPAM.",
              )}
            </p>
            <div className="form-field">
              <label htmlFor="confirm-purge-project-code">
                {t(
                  <>
                    Nhập mã dự án <span className="mono font-semibold text-text">{purgingProject.code}</span> để xác nhận xóa vĩnh viễn
                  </>,
                  <>
                    Type project code <span className="mono font-semibold text-text">{purgingProject.code}</span> to confirm permanent deletion
                  </>,
                )}
              </label>
              <input
                id="confirm-purge-project-code"
                className="input mono"
                autoFocus
                autoComplete="off"
                value={purgeConfirmCode}
                onChange={(event) => setPurgeConfirmCode(event.target.value)}
                placeholder={purgingProject.code}
              />
            </div>
            <div className="cluster pt-1">
              <Button
                type="submit"
                variant="danger"
                disabled={purgingBusy || purgeConfirmCode.trim() !== purgingProject.code}
              >
                <Icon name="trash" size={14} />
                {purgingBusy ? t("Đang xóa vĩnh viễn…", "Deleting permanently…") : t("Xóa vĩnh viễn", "Delete permanently")}
              </Button>
              <Button disabled={purgingBusy} onClick={() => setPurgingProject(null)}>
                {t("Hủy", "Cancel")}
              </Button>
            </div>
          </form>
        </Dialog>
      )}

      {params.has("new") && editable && (
        <ProjectDialog categories={categories} onClose={() => setParams(next => { next.delete("new"); return next; })} onSaved={(project) => navigate(`/projects/${project.id}`)} />
      )}
      {editingCategoryProject && (
        <ProjectCategoryDialog
          project={editingCategoryProject}
          categories={categories}
          onClose={() => setEditingCategoryProject(null)}
          onSaved={async () => {
            await refresh();
            setEditingCategoryProject(null);
          }}
        />
      )}
      {renamingGroup && (
        <RenameGroupDialog
          groupName={renamingGroup}
          count={(projects.data ?? []).filter((p) => p.category?.trim() === renamingGroup).length}
          onClose={() => setRenamingGroup(null)}
          onSaved={async (nextName) => {
            setCollapsed((prev) => {
              if (!prev.has(renamingGroup)) return prev;
              const next = new Set(prev);
              next.delete(renamingGroup);
              if (nextName) next.add(nextName);
              return next;
            });
            if (categoryFilter === renamingGroup) setCategoryFilter(nextName);
            await refresh();
            setRenamingGroup(null);
          }}
        />
      )}
    </Panel>
  );
}

function RenameGroupDialog({
  groupName,
  count,
  onClose,
  onSaved,
}: {
  groupName: string;
  count: number;
  onClose: () => void;
  onSaved: (nextName: string) => Promise<void>;
}) {
  const t = useT();
  const [value, setValue] = useState(groupName);
  return (
    <Dialog title={t(`Đổi tên nhóm: ${groupName}`, `Rename group: ${groupName}`)} onClose={onClose}>
      <Form
        submit={t("Đổi tên", "Rename")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async () => {
          const nextName = value.trim();
          if (!nextName || nextName === groupName) {
            onClose();
            return;
          }
          const res = await api<{ updated: number }>("PATCH", "/projects/categories/rename", {
            from: groupName,
            to: nextName,
          });
          toast(
            t(
              `Đã đổi tên nhóm thành "${nextName}" (${res.updated} dự án)`,
              `Renamed group to "${nextName}" (${res.updated} ${res.updated === 1 ? "project" : "projects"})`,
            ),
          );
          await onSaved(nextName);
        }}
      >
        <div className="form-field">
          <label htmlFor="rename-proj-group">{t("Tên nhóm mới", "New group name")}</label>
          <input
            id="rename-proj-group"
            className="input"
            autoFocus
            required
            maxLength={80}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <span className="text-[11.5px] text-muted">
            {t(
              `Áp dụng hàng loạt cho ${count} dự án trong nhóm này (nhập trùng tên nhóm khác sẽ gộp chung).`,
              `Updates all ${count} ${count === 1 ? "project" : "projects"} in this group (using an existing group name merges them).`,
            )}
          </span>
        </div>
      </Form>
    </Dialog>
  );
}

function ProjectCategoryDialog({
  project,
  categories,
  onClose,
  onSaved,
}: {
  project: ProjectRow;
  categories: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const [value, setValue] = useState(project.category ?? "");
  return (
    <Dialog draft={value} title={t(`Phân loại dự án: ${project.name}`, `Group project: ${project.name}`)} onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async () => {
          await api("PATCH", `/projects/${project.id}/category`, { category: value.trim() });
          toast(t("Đã cập nhật nhóm dự án", "Project group updated"));
          await onSaved();
        }}
      >
        <div className="form-field">
          <label htmlFor="quick-proj-cat">{t("Nhóm / Phân loại (tự nhập hoặc chọn nhanh)", "Group / Category (custom or pick below)")}</label>
          <input
            id="quick-proj-cat"
            className="input"
            autoFocus
            maxLength={80}
            placeholder={t("vd: SaaS, Khách hàng Viettel, Nội bộ…", "e.g. SaaS, Customer A, Internal…")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <span className="text-[11.5px] text-muted">
            {t("Để trống nếu muốn bỏ phân loại.", "Leave blank to uncategorize.")}
          </span>
        </div>
        {categories.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setValue(cat)}
                className={`btn btn--small ${value.trim() === cat ? "btn--primary" : ""}`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
      </Form>
    </Dialog>
  );
}

export function ProjectDialog({
  project,
  categories = [],
  onClose,
  onSaved,
}: {
  project?: ProjectRow;
  categories?: string[];
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const contacts = useContacts();
  const [owner, setOwner] = useState(project?.owner_id ?? "");
  const [pm, setPm] = useState(project?.pm_id ?? "");
  const [bo, setBo] = useState(project?.bo_id ?? "");
  const [appBo, setAppBo] = useState(project?.app_bo_id ?? "");
  const [deployDev, setDeployDev] = useState(project?.deploy_dev_id ?? "");
  const [projectDev, setProjectDev] = useState(project?.project_dev_id ?? "");
  const [category, setCategory] = useState(project?.category ?? "");
  const people = (contacts.data ?? [])
    .filter((item) => item.active || item.id === owner || item.id === pm || item.id === bo || item.id === appBo || item.id === deployDev || item.id === projectDev)
    .map((item) => ({ id: item.id, name: item.name, detail: personDetail(contactAccount(item), item.email || item.department) }));
  const addPerson = async (name: string) => {
    const contact: Contact = { kind: "person", name, email: "", phone: "", department: "", active: true };
    const saved = await api<Saved<Contact>>("POST", "/contacts", contact);
    await contacts.refetch();
    return saved.id;
  };
  return (
    <Dialog title={project ? t("Sửa dự án", "Edit project") : t("Tạo dự án", "New project")} onClose={onClose}>
      <Form
        submit={project ? t("Lưu", "Save") : t("Tạo dự án", "Create project")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values, markSaved) => {
          const input: NewProject = {
            code: values.code ?? "",
            name: values.name ?? "",
            category: category.trim(),
            summary: values.summary ?? project?.summary ?? "",
            description: values.description ?? "",
            icon_name: project?.icon_name ?? null,
            icon_color: project?.icon_color ?? null,
            icon_data: project?.icon_data ?? null,
            links: project?.links ?? [],
            owner_id: owner || null,
            pm_id: pm || null,
            bo_id: bo || null,
            app_bo_id: appBo || null,
            deploy_dev_id: deployDev || null,
            project_dev_id: projectDev || null,
          };
          const saved = project
            ? await api<Project>("PATCH", `/projects/${project.id}`, { ...input, archived: project.archived, version: project.version })
            : await api<Project>("POST", "/projects", input);
          await refresh();
          toast(t(`Đã lưu ${saved.name}`, `Saved ${saved.name}`));
          markSaved();
          onSaved(saved);
        }}
      >
        <Field label={t("Tên dự án", "Project name")} name="name" defaultValue={project?.name} required maxLength={200} autoFocus />
        <Field
          label={t("Mã dự án", "Project code")}
          name="code"
          defaultValue={project?.code}
          className="mono"
          required
          maxLength={40}
          hint={t("Ngắn, không trùng, dùng trong báo cáo và file CSV.", "Short and unique, used in reports and CSV exports.")}
        />
        <div className="form-field">
          <label htmlFor="new-proj-category">{t("Nhóm / Phân loại", "Group / Category")}</label>
          <input
            id="new-proj-category"
            list="new-proj-category-list"
            className="input"
            maxLength={80}
            placeholder={t("vd: SaaS, Khách hàng A, Nội bộ…", "e.g. SaaS, Customer A, Internal…")}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
          <datalist id="new-proj-category-list">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <Field
          label={t("Tóm tắt ngắn", "Short summary")}
          name="summary"
          defaultValue={project?.summary}
          maxLength={200}
          placeholder={t("Một dòng mô tả nhanh mục đích dự án", "One-line summary of the project")}
        />
        <TextField label={t("Mô tả chi tiết", "Description")} name="description" defaultValue={project?.description} maxLength={5000} />
        <div className="form-grid">
          <Picker label="Owner" name="owner_id" value={owner} onChange={setOwner} options={people} onCreate={addPerson} />
          <Picker label="PM" name="pm_id" value={pm} onChange={setPm} options={people} onCreate={addPerson} />
          <Picker label={t("BO hạ tầng", "Infra BO")} name="bo_id" value={bo} onChange={setBo} options={people} onCreate={addPerson} />
          <Picker label={t("BO ứng dụng", "App BO")} name="app_bo_id" value={appBo} onChange={setAppBo} options={people} onCreate={addPerson} />
          <Picker label={t("Dev dự án", "Project dev")} name="project_dev_id" value={projectDev} onChange={setProjectDev} options={people} onCreate={addPerson} />
          <Picker label={t("Dev triển khai", "Deployment dev")} name="deploy_dev_id" value={deployDev} onChange={setDeployDev} options={people} onCreate={addPerson} />
        </div>
      </Form>
    </Dialog>
  );
}

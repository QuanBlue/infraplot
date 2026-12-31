import { contactAccount, personDetail } from "../lib/people";
import { ProfileHover } from "./ProfileCard";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import { type Saved, useContacts, useIps, useNetworks, usePrefixes, useProjects, useRefresh } from "../api/queries";
import type { Contact, IpRow, Prefix, Project, ProjectLink, ProjectMember, ProjectRow, ProjectUpdate } from "../api/types";
import { Icon, type IconName } from "./Icon";
import { IpAddresses, IpTable, PrefixDialog } from "./IpWidgets";
import { Picker } from "./Picker";
import { LINK_KIND_ICONS, PROJECT_COLORS, PROJECT_ICONS, ProjectIcon } from "./ProjectIcon";
import { dropNote, showNote, toast, toastError } from "./toast";
import { ActionButton, Button, Dialog, Dropdown, Empty, ErrorMessage, IconButton, Status } from "./ui";
import { UNDO_MS } from "./undoDelete";
import { number } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { contains, range } from "../lib/ip";
import { projectRoleLabels } from "../lib/labels";
import { useMe } from "../me";

const MAX_ICON_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function ProjectSettings({
  project,
  members,
  membersError,
  canArchive,
  onManageMembers,
}: {
  project: ProjectRow;
  members: ProjectMember[] | undefined;
  membersError: unknown;
  canArchive: boolean;
  onManageMembers: () => void;
}) {
  const { lang, t } = useI18n();
  const { can, canDeleteProject } = useMe();
  const navigate = useNavigate();
  const projectRoles = projectRoleLabels(lang);
  const refresh = useRefresh();
  const contacts = useContacts();
  const projects = useProjects();
  const prefixes = usePrefixes();
  const existingCategories = useMemo(
    () =>
      [...new Set((projects.data ?? []).map((p) => p.category?.trim()).filter((c): c is string => !!c))].sort((a, b) =>
        a.localeCompare(b, lang),
      ),
    [projects.data, lang],
  );
  const [params, setParams] = useSearchParams();
  const canViewIp = can("networks.view");
  const projectPrefixCount = (prefixes.data ?? []).filter((p) => p.project_id === project.id).length;

  type SettingsSection = "general" | "links" | "members" | "ips" | "danger";
  const rawSection = params.get("section") as SettingsSection | null;
  const validSections: SettingsSection[] = [
    "general",
    "links",
    "members",
    ...(canViewIp ? (["ips"] as SettingsSection[]) : []),
    ...(canArchive ? (["danger"] as SettingsSection[]) : []),
  ];
  const section: SettingsSection = rawSection && validSections.includes(rawSection) ? rawSection : "general";
  const openSection = (next: SettingsSection) => {
    const updated = new URLSearchParams(params);
    updated.set("tab", "settings");
    if (next === "general") updated.delete("section");
    else updated.set("section", next);
    setParams(updated, { replace: true });
  };

  const navGroups: { label: string; items: { key: SettingsSection; icon: IconName; label: string; count?: number }[] }[] = [
    {
      label: t("Cấu hình", "Configuration"),
      items: [
        { key: "general", icon: "gear", label: t("Thông tin chung", "General & Icon") },
        { key: "links", icon: "link", label: t("Liên kết", "Quick links"), count: (project.links ?? []).length },
        ...(canViewIp ? [{ key: "ips" as const, icon: "globe" as const, label: t("IP & Dải mạng", "IP & Prefixes"), count: projectPrefixCount }] : []),
      ],
    },
    {
      label: t("Truy cập & Lưu trữ", "Access & Lifecycle"),
      items: [
        { key: "members", icon: "user", label: t("Thành viên", "Members & roles"), count: members?.length ?? 0 },
        ...(canArchive ? [{ key: "danger" as const, icon: "archive" as const, label: t("Vùng nguy hiểm", "Danger zone") }] : []),
      ],
    },
  ];

  // General & Icon state
  const [name, setName] = useState(project.name);
  const [code, setCode] = useState(project.code);
  const [category, setCategory] = useState(project.category ?? "");
  const [summary, setSummary] = useState(project.summary ?? "");
  const [description, setDescription] = useState(project.description ?? "");
  const [iconName, setIconName] = useState<string>(project.icon_name ?? "folder");
  const [iconColor, setIconColor] = useState<string>(project.icon_color ?? "");
  const [iconData, setIconData] = useState<string | null>(project.icon_data ?? null);
  const [owner, setOwner] = useState(project.owner_id ?? "");
  const [bo, setBo] = useState(project.bo_id ?? "");
  const [pm, setPm] = useState(project.pm_id ?? "");
  const [appBo, setAppBo] = useState(project.app_bo_id ?? "");
  const [deployDev, setDeployDev] = useState(project.deploy_dev_id ?? "");
  const [projectDev, setProjectDev] = useState(project.project_dev_id ?? "");
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [generalError, setGeneralError] = useState<unknown>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Links state
  const [links, setLinks] = useState<ProjectLink[]>(() => project.links ?? []);
  const [savingLinks, setSavingLinks] = useState(false);
  const [linksError, setLinksError] = useState<unknown>(null);

  // Delete (move to Trash) dialog state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmCode, setDeleteConfirmCode] = useState("");
  const [deletingProject, setDeletingProject] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const canDelete = canDeleteProject(project.id);

  const generalDirty =
    name.trim() !== project.name ||
    code.trim() !== project.code ||
    category.trim() !== (project.category ?? "") ||
    summary.trim() !== (project.summary ?? "") ||
    description !== (project.description ?? "") ||
    (iconData ?? null) !== (project.icon_data ?? null) ||
    (!iconData && (iconName !== (project.icon_name ?? "folder") || iconColor !== (project.icon_color ?? ""))) ||
    (owner || null) !== (project.owner_id ?? null) ||
    (bo || null) !== (project.bo_id ?? null) ||
    (pm || null) !== (project.pm_id ?? null) ||
    (appBo || null) !== (project.app_bo_id ?? null) ||
    (deployDev || null) !== (project.deploy_dev_id ?? null) ||
    (projectDev || null) !== (project.project_dev_id ?? null);

  const linksDirty = JSON.stringify(links) !== JSON.stringify(project.links ?? []);

  // Sync local form state when project version changes (e.g. after save or switching projects)
  useEffect(() => {
    setName(project.name);
    setCode(project.code);
    setCategory(project.category ?? "");
    setSummary(project.summary ?? "");
    setDescription(project.description ?? "");
    setIconName(project.icon_name ?? "folder");
    setIconColor(project.icon_color ?? "");
    setIconData(project.icon_data ?? null);
    setOwner(project.owner_id ?? "");
    setBo(project.bo_id ?? "");
    setPm(project.pm_id ?? "");
    setAppBo(project.app_bo_id ?? "");
    setDeployDev(project.deploy_dev_id ?? "");
    setProjectDev(project.project_dev_id ?? "");
    setLinks(project.links ?? []);
  }, [project.id, project.version]);

  const people = (contacts.data ?? [])
    .filter((item) => item.active || item.id === owner || item.id === bo || item.id === pm || item.id === appBo || item.id === deployDev || item.id === projectDev)
    .map((item) => ({ id: item.id, name: item.name, detail: personDetail(contactAccount(item), item.email || item.department) }));

  const addPerson = async (personName: string) => {
    const contact: Contact = { kind: "person", name: personName, email: "", phone: "", department: "", active: true };
    const saved = await api<Saved<Contact>>("POST", "/contacts", contact);
    await contacts.refetch();
    return saved.id;
  };

  const buildPayload = (overrides: Partial<ProjectUpdate> = {}): ProjectUpdate => ({
    code: project.code,
    name: project.name,
    category: project.category ?? "",
    summary: project.summary ?? "",
    description: project.description ?? "",
    icon_name: project.icon_name,
    icon_color: project.icon_color,
    icon_data: project.icon_data,
    links: project.links ?? [],
    owner_id: project.owner_id,
    bo_id: project.bo_id,
    pm_id: project.pm_id,
    app_bo_id: project.app_bo_id,
    deploy_dev_id: project.deploy_dev_id,
    project_dev_id: project.project_dev_id,
    archived: project.archived,
    version: project.version,
    ...overrides,
  });

  const handleFilePick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!ALLOWED_MIME.has(file.type)) {
      toast(t("Chỉ hỗ trợ ảnh PNG, JPEG, WebP hoặc GIF.", "Only PNG, JPEG, WebP, or GIF images are supported."));
      return;
    }
    if (file.size > MAX_ICON_BYTES) {
      toast(t("Ảnh icon vượt quá 2 MB.", "Icon image must be 2 MB or smaller."));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setIconData(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const saveGeneral = async (event: React.FormEvent) => {
    event.preventDefault();
    setGeneralError(null);
    setSavingGeneral(true);
    try {
      const payload = buildPayload({
        name: name.trim(),
        code: code.trim(),
        category: category.trim(),
        summary: summary.trim(),
        description,
        icon_name: iconData ? null : iconName || null,
        icon_color: iconData ? null : iconColor || null,
        icon_data: iconData,
        owner_id: owner || null,
        bo_id: bo || null,
        pm_id: pm || null,
        app_bo_id: appBo || null,
        deploy_dev_id: deployDev || null,
        project_dev_id: projectDev || null,
      });
      await api<Project>("PATCH", `/projects/${project.id}`, payload);
      await refresh();
      toast(t("Đã lưu thông tin dự án", "Project details saved"));
    } catch (err) {
      setGeneralError(err);
    } finally {
      setSavingGeneral(false);
    }
  };

  const saveLinks = async (event: React.FormEvent) => {
    event.preventDefault();
    setLinksError(null);
    const cleaned = links
      .map((item) => ({ kind: item.kind || "other", label: item.label.trim(), url: item.url.trim() }))
      .filter((item) => item.label || item.url);
    setSavingLinks(true);
    try {
      const payload = buildPayload({ links: cleaned });
      await api<Project>("PATCH", `/projects/${project.id}`, payload);
      await refresh();
      toast(t("Đã lưu liên kết dự án", "Project links saved"));
    } catch (err) {
      setLinksError(err);
    } finally {
      setSavingLinks(false);
    }
  };

  const kindLabels: Record<string, string> = {
    git: "Git",
    docs: t("Tài liệu / Docs", "Docs / Wiki"),
    app: "Web / App",
    monitoring: "Monitoring",
    other: t("Khác", "Other"),
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:grid md:grid-cols-[214px_minmax(0,1fr)]">
      <nav aria-label={t("Mục cài đặt dự án", "Project settings sections")} className="subnav self-start">
        {navGroups.map((group) => (
          <div key={group.label} className="subnav-group">
            <div className="subnav-group__label">{group.label}</div>
            {group.items.map((item) => {
              const active = section === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  className={`subnav-item ${active ? "is-active" : ""}`}
                  onClick={() => openSection(item.key)}
                >
                  <Icon name={item.icon} size={15} />
                  <span className="min-w-0 flex-1 truncate whitespace-nowrap">{item.label}</span>
                  {item.count !== undefined && <span className="subnav-item__count">{item.count}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="proj-subnav-pane flex min-h-0 min-w-0 flex-1 flex-col">
        {/* 1. General Info & Icon */}
        {section === "general" && (
        <form className="profile-card" onSubmit={saveGeneral}>
        <div className="profile-card__head">
          <div>
            <h2>{t("Thông tin & biểu tượng dự án", "Project info & icon")}</h2>
            <p>{t("Chỉnh tên, mã, biểu tượng, tóm tắt và mục đích hoạt động của dự án.", "Configure name, code, icon, summary, and what this project does.")}</p>
          </div>
          <Button type="submit" variant="primary" disabled={savingGeneral || !generalDirty}>
            <Icon name="save" size={14} />
            {savingGeneral ? t("Đang lưu…", "Saving…") : t("Lưu thay đổi", "Save changes")}
          </Button>
        </div>
        <div className="profile-card__body !gap-5">
          <ErrorMessage error={generalError} />

          {/* Icon picker */}
          <div className="flex flex-wrap items-start gap-4 border-b border-border pb-4">
            <ProjectIcon
              project={{ icon_name: iconName, icon_color: iconColor || null, icon_data: iconData }}
              size="lg"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={handleFilePick}
                />
                <Button small onClick={() => fileRef.current?.click()}>
                  <Icon name="upload" size={13} />
                  {iconData ? t("Đổi ảnh logo", "Change logo image") : t("Tải ảnh logo (≤ 2 MB)", "Upload logo (≤ 2 MB)")}
                </Button>
                {iconData && (
                  <Button small variant="quiet" onClick={() => setIconData(null)}>
                    {t("Dùng icon có sẵn", "Use built-in icon")}
                  </Button>
                )}
              </div>

              {!iconData && (
                <>
                  <div className="proj-icon-grid" role="radiogroup" aria-label={t("Chọn biểu tượng", "Choose icon")}>
                    {PROJECT_ICONS.map((item) => {
                      const active = iconName === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={item.label}
                          className={`proj-icon-opt ${active ? "is-active" : ""}`}
                          onClick={() => setIconName(item.id)}
                        >
                          <Icon name={item.id} size={15} />
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-muted">{t("Màu biểu tượng:", "Icon color:")}</span>
                    <button
                      type="button"
                      className={`proj-color-dot proj-color-dot--default ${!iconColor ? "is-active" : ""}`}
                      title={t("Mặc định", "Default")}
                      onClick={() => setIconColor("")}
                    />
                    {PROJECT_COLORS.map((color) => (
                      <button
                        key={color.hex}
                        type="button"
                        className={`proj-color-dot ${iconColor === color.hex ? "is-active" : ""}`}
                        style={{ backgroundColor: color.hex }}
                        title={color.label}
                        onClick={() => setIconColor(color.hex)}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Name, Code & Category */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="form-field">
              <label htmlFor="proj-name">
                {t("Tên dự án", "Project name")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input
                id="proj-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={200}
              />
            </div>
            <div className="form-field">
              <label htmlFor="proj-code">
                {t("Mã dự án", "Project code")} <span className="font-normal text-muted">{t("(bắt buộc)", "(required)")}</span>
              </label>
              <input
                id="proj-code"
                className="input mono"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
                maxLength={40}
              />
            </div>
            <div className="form-field">
              <label htmlFor="proj-category">{t("Nhóm / Phân loại", "Group / Category")}</label>
              <input
                id="proj-category"
                list="project-category-options"
                className="input"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                maxLength={80}
                placeholder={t("vd: SaaS, Khách hàng A, Nội bộ…", "e.g. SaaS, Customer A, Internal…")}
              />
              <datalist id="project-category-options">
                {existingCategories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
          </div>

          {/* Summary */}
          <div className="form-field">
            <label htmlFor="proj-summary">{t("Tóm tắt ngắn", "Short summary")}</label>
            <input
              id="proj-summary"
              className="input"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              maxLength={200}
              placeholder={t("Một dòng ngắn gọn mô tả dự án (hiện ngay dưới tên dự án)", "One-line summary shown under the project title")}
            />
          </div>

          {/* Description / Purpose */}
          <div className="form-field">
            <label htmlFor="proj-desc">{t("Mô tả chi tiết / Dự án làm gì", "Detailed description / What this project does")}</label>
            <textarea
              id="proj-desc"
              className="input min-h-[120px] py-2"
              rows={5}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={5000}
              placeholder={t(
                "Mô tả mục đích nghiệp vụ, phạm vi hệ thống, thành phần chính hoặc lưu ý khi vận hành…",
                "Describe the business purpose, system scope, core components, or operational notes…",
              )}
            />
          </div>

          {/* Ownership: Owner, PM, BO hạ tầng, BO ứng dụng, Dev dự án, Dev triển khai */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Picker label="Owner" name="owner_id" value={owner} onChange={setOwner} options={people} onCreate={addPerson} />
            <Picker label="PM" name="pm_id" value={pm} onChange={setPm} options={people} onCreate={addPerson} />
            <Picker label={t("BO hạ tầng", "Infra BO")} name="bo_id" value={bo} onChange={setBo} options={people} onCreate={addPerson} />
            <Picker label={t("BO ứng dụng", "App BO")} name="app_bo_id" value={appBo} onChange={setAppBo} options={people} onCreate={addPerson} />
            <Picker label={t("Dev dự án", "Project dev")} name="project_dev_id" value={projectDev} onChange={setProjectDev} options={people} onCreate={addPerson} />
            <Picker label={t("Dev triển khai", "Deployment dev")} name="deploy_dev_id" value={deployDev} onChange={setDeployDev} options={people} onCreate={addPerson} />
          </div>
        </div>
      </form>
        )}

      {/* 2. Quick Links */}
      {section === "links" && (
      <form className="profile-card" onSubmit={saveLinks}>
        <div className="profile-card__head">
          <div>
            <h2>{t("Liên kết tài liệu & công cụ", "Documentation & tool links")}</h2>
            <p>{t("Gắn đường dẫn Git repo, Wiki, URL chạy thật hoặc Grafana để cả nhóm truy cập nhanh.", "Attach Git repos, Wiki, live URLs, or monitoring dashboards for quick access.")}</p>
          </div>
          <Button type="submit" variant="primary" disabled={savingLinks || !linksDirty}>
            <Icon name="save" size={14} />
            {savingLinks ? t("Đang lưu…", "Saving…") : t("Lưu liên kết", "Save links")}
          </Button>
        </div>
        <div className="profile-card__body">
          <ErrorMessage error={linksError} />
          {links.length > 0 ? (
            <div className="flex flex-col gap-2.5">
              {links.map((item, idx) => (
                <div key={idx} className="proj-link-row">
                  <Dropdown
                    className="!w-[146px] flex-none"
                    aria-label={t("Loại liên kết", "Link type")}
                    value={item.kind}
                    options={Object.entries(kindLabels).map(([key, label]) => ({ value: key, label }))}
                    onChange={(next) => {
                      const updated = [...links];
                      updated[idx] = { ...item, kind: next };
                      setLinks(updated);
                    }}
                  />
                  <input
                    className="input !w-[180px] flex-none max-[640px]:!w-full"
                    placeholder={t("Tên hiển thị (VD: GitLab)", "Label (e.g. GitLab)")}
                    value={item.label}
                    maxLength={80}
                    onChange={(event) => {
                      const next = [...links];
                      next[idx] = { ...item, label: event.target.value };
                      setLinks(next);
                    }}
                  />
                  <input
                    className="input mono min-w-0 flex-1"
                    type="url"
                    placeholder="https://..."
                    value={item.url}
                    maxLength={500}
                    onChange={(event) => {
                      const next = [...links];
                      next[idx] = { ...item, url: event.target.value };
                      setLinks(next);
                    }}
                  />
                  <IconButton
                    label={t("Xóa liên kết", "Remove link")}
                    onClick={() => setLinks(links.filter((_, i) => i !== idx))}
                  >
                    <Icon name="trash" size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted">
              {t("Chưa có liên kết nào. Bấm nút bên dưới để thêm Git, tài liệu hoặc trang giám sát.", "No links yet. Add Git repos, docs, or monitoring dashboards below.")}
            </p>
          )}
          <div>
            <Button
              small
              disabled={links.length >= 20}
              onClick={() => setLinks([...links, { kind: "git", label: "", url: "" }])}
            >
              <Icon name="plus" size={13} />
              {t("Thêm liên kết", "Add link")}
            </Button>
          </div>
        </div>
      </form>
      )}

        {/* 3. Members & Roles */}
        {section === "members" && (
        <section className="profile-card">
        <div className="profile-card__head">
          <div>
            <h2>{t("Thành viên & phân quyền", "Members & roles")}</h2>
            <p>{t("Quản lý người được xem dự án và phân quyền Owner, BO và Thành viên.", "Manage who can access this project and assign Owner, BO and Member roles.")}</p>
          </div>
          <Button onClick={onManageMembers}>
            <Icon name="user" size={14} />
            {t("Quản lý thành viên", "Manage members")}
          </Button>
        </div>
        <div className="profile-card__body">
          <ErrorMessage error={membersError} />
          {members && members.length > 0 ? (
            <div className="flex flex-col">
              {members.map((person) => (
                <div key={person.id} className="profile-row">
                  <div className="min-w-0">
                    <div className="truncate font-medium"><ProfileHover userId={person.id} projectId={project.id} name={person.name} account={person.username} /></div>
                    <div className="truncate text-[12px] text-muted">{person.email}</div>
                  </div>
                  <span className="tag">{projectRoles[person.role][0]}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted">{t("Chưa có thành viên nào trong dự án này.", "No members in this project yet.")}</p>
          )}
        </div>
      </section>
        )}

      {/* 4. Danger Zone */}
      {section === "danger" && canArchive && (
        <div className="flex flex-col gap-3">
          <section className="profile-card">
            <div className="profile-card__head">
              <div>
                <h2>{t("Lưu trữ dự án", "Archive project")}</h2>
                <p>
                  {project.archived
                    ? t("Dự án đang ở trạng thái lưu trữ. Mở lại để tiếp tục thêm server và hiện trong danh sách chọn.", "This project is archived. Restore it to accept new servers and appear in pickers.")
                    : t("Dự án lưu trữ sẽ không nhận server mới và ẩn khỏi danh sách chọn. Có thể mở lại bất cứ lúc nào.", "Archived projects cannot receive new servers and are hidden from pickers. You can restore it anytime.")}
                </p>
              </div>
              <ActionButton
                variant={project.archived ? "primary" : "danger"}
                ask={
                  project.archived
                    ? undefined
                    : t(
                        "Dự án lưu trữ không nhận server mới và không hiện trong danh sách chọn. Mở lại được bất cứ lúc nào.",
                        "Archived projects cannot receive new servers and are hidden from pickers. You can restore it anytime.",
                      )
                }
                action={async () => {
                  await api("PATCH", `/projects/${project.id}`, buildPayload({ archived: !project.archived }));
                  await refresh();
                  toast(project.archived ? t("Đã mở lại dự án", "Project restored") : t("Đã lưu trữ dự án", "Project archived"));
                }}
              >
                <Icon name={project.archived ? "restore" : "archive"} size={14} />
                {project.archived ? t("Mở lại dự án", "Restore project") : t("Lưu trữ dự án", "Archive project")}
              </ActionButton>
            </div>
          </section>

          {canDelete && (
            <section className="profile-card border-error/35">
              <div className="profile-card__head">
                <div>
                  <h2 className="text-error">{t("Xóa dự án", "Delete project")}</h2>
                  <p>
                    {t(
                      "Chuyển dự án cùng toàn bộ server, sơ đồ, tên miền và lỗ hổng bên trong vào Thùng rác. Bạn có thể khôi phục trong vòng 30 ngày trước khi hệ thống tự xóa vĩnh viễn.",
                      "Move this project and all of its servers, maps, domains, and vulnerabilities to Trash. You can restore it within 30 days before it is permanently deleted.",
                    )}
                  </p>
                </div>
                <Button
                  variant="danger"
                  onClick={() => {
                    setDeleteConfirmCode("");
                    setDeleteError(null);
                    setDeleteDialogOpen(true);
                  }}
                >
                  <Icon name="trash" size={14} />
                  {t("Xóa dự án", "Delete project")}
                </Button>
              </div>
            </section>
          )}

          {deleteDialogOpen && (
            <Dialog dirty={false}
              title={t(`Xóa dự án ${project.name}?`, `Delete project ${project.name}?`)}
              onClose={() => !deletingProject && setDeleteDialogOpen(false)}
            >
              <form
                className="flex flex-col gap-3.5"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (deleteConfirmCode.trim() !== project.code) return;
                  setDeletingProject(true);
                  setDeleteError(null);
                  try {
                    await api("DELETE", `/projects/${project.id}`);
                    await refresh();
                    const note = `trash-${project.id}`;
                    showNote({
                      id: note,
                      text: t(
                        `Đã chuyển ${project.name} vào Thùng rác (có thể khôi phục trong 30 ngày).`,
                        `Moved ${project.name} to Trash (recoverable for 30 days).`,
                      ),
                      ms: UNDO_MS,
                      // Whoever may delete a project may also restore it.
                      onUndo: () => {
                        dropNote(note);
                        void api("POST", `/projects/${project.id}/restore`).then(
                          () => toast(t(`Đã khôi phục dự án ${project.name}`, `Restored project ${project.name}`)),
                          (error: Error) => toastError(error.message),
                        ).finally(refresh);
                      },
                    });
                    setDeleteDialogOpen(false);
                    void navigate("/projects?view=trash");
                  } catch (err) {
                    setDeleteError(err);
                  } finally {
                    setDeletingProject(false);
                  }
                }}
              >
                <ErrorMessage error={deleteError} />
                <p className="text-[13px] text-muted">
                  {t(
                    <>
                      Dự án <b className="text-text">{project.name}</b> sẽ bị ẩn ngay lập tức khỏi danh sách dự án, server, tên miền, sơ đồ và báo cáo. Dự án sẽ nằm trong <b>Thùng rác 30 ngày</b> để bạn khôi phục nếu xóa nhầm.
                    </>,
                    <>
                      Project <b className="text-text">{project.name}</b> will be hidden immediately from projects, servers, domains, maps, and reports. It stays in <b>Trash for 30 days</b> so you can restore it if needed.
                    </>,
                  )}
                </p>
                <div className="form-field">
                  <label htmlFor="confirm-delete-project-code">
                    {t(
                      <>
                        Nhập mã dự án <span className="mono font-semibold text-text">{project.code}</span> để xác nhận
                      </>,
                      <>
                        Type project code <span className="mono font-semibold text-text">{project.code}</span> to confirm
                      </>,
                    )}
                  </label>
                  <input
                    id="confirm-delete-project-code"
                    className="input mono"
                    autoFocus
                    autoComplete="off"
                    value={deleteConfirmCode}
                    onChange={(event) => setDeleteConfirmCode(event.target.value)}
                    placeholder={project.code}
                  />
                </div>
                <div className="cluster pt-1">
                  <Button
                    type="submit"
                    variant="danger"
                    disabled={deletingProject || deleteConfirmCode.trim() !== project.code}
                  >
                    <Icon name="trash" size={14} />
                    {deletingProject ? t("Đang chuyển vào thùng rác…", "Moving to Trash…") : t("Chuyển vào thùng rác", "Move to Trash")}
                  </Button>
                  <Button disabled={deletingProject} onClick={() => setDeleteDialogOpen(false)}>
                    {t("Hủy", "Cancel")}
                  </Button>
                </div>
              </form>
            </Dialog>
          )}
        </div>
      )}

      {/* 5. Project IP & Prefix Management */}
      {section === "ips" && <ProjectIpSection project={project} />}
      </div>
    </div>
  );
}

function ProjectIpSection({ project }: { project: ProjectRow }) {
  const { t } = useI18n();
  const { can } = useMe();
  const refresh = useRefresh();
  const canViewIp = can("networks.view");
  const canEditIp = can("networks.edit");
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const ips = useIps();
  const [chosenId, setChosenId] = useState("");
  const [editingPrefix, setEditingPrefix] = useState<Saved<Prefix> | null | "new">(null);
  const [attaching, setAttaching] = useState(false);
  const [attachId, setAttachId] = useState("");

  const projectPrefixes = useMemo(
    () => (prefixes.data ?? []).filter((p) => p.project_id === project.id),
    [prefixes.data, project.id],
  );
  const unassignedPrefixes = useMemo(
    () => (prefixes.data ?? []).filter((p) => !p.project_id),
    [prefixes.data],
  );
  const usedByPrefix = useMemo(() => {
    const map = new Map<string, IpRow[]>();
    for (const prefix of projectPrefixes) {
      map.set(
        prefix.id,
        (ips.data ?? []).filter((ip) => ip.network_id === prefix.network_id && contains(prefix.cidr, ip.address)),
      );
    }
    return map;
  }, [projectPrefixes, ips.data]);
  const projectServerIps = useMemo(
    () => (ips.data ?? []).filter((ip) => ip.project === project.code),
    [ips.data, project.code],
  );

  if (!canViewIp) return null;

  const networkName = (id: string) => networks.data?.find((n) => n.id === id)?.name ?? "";
  const current = projectPrefixes.find((p) => p.id === chosenId) ?? projectPrefixes[0];

  const attachExisting = async () => {
    const target = unassignedPrefixes.find((p) => p.id === attachId);
    if (!target) return;
    await api("PATCH", `/prefixes/${target.id}`, {
      network_id: target.network_id,
      project_id: project.id,
      cidr: target.cidr,
      vlan: target.vlan,
      gateway: target.gateway,
      note: target.note,
      version: target.version,
    });
    await refresh();
    toast(t(`Đã gán dải ${target.cidr} cho dự án`, `Linked ${target.cidr} to project`));
    setAttaching(false);
    setAttachId("");
    setChosenId(target.id);
  };

  return (
    <section className="profile-card col-span-full">
      <div className="profile-card__head">
        <div>
          <h2>{t("Quản lý IP & Dải mạng dự án", "Project IP & Prefixes")}</h2>
          <p>
            {t(
              "Quản lý các dải mạng (CIDR) thuộc riêng dự án này, xem sơ đồ IP trống và gán trực tiếp cho server.",
              "Manage CIDR prefixes dedicated to this project, inspect available IPs, and assign them to servers.",
            )}
          </p>
        </div>
        {canEditIp && (
          <div className="cluster">
            {unassignedPrefixes.length > 0 && (
              <Button
                onClick={() => {
                  setAttachId(unassignedPrefixes[0]?.id ?? "");
                  setAttaching(true);
                }}
              >
                <Icon name="link" size={14} />
                {t("Gán dải có sẵn", "Link existing")}
              </Button>
            )}
            <Button variant="primary" disabled={!networks.data?.length} onClick={() => setEditingPrefix("new")}>
              <Icon name="plus" size={14} />
              {t("Thêm dải mạng", "Add prefix")}
            </Button>
          </div>
        )}
      </div>
      <div className="profile-card__body flex flex-col gap-5">
        {projectPrefixes.length > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="table min-w-[640px]">
                <thead>
                  <tr>
                    <th className="w-[18%]">{t("Dải mạng", "Prefix")}</th>
                    <th>{t("Tên", "Name")}</th>
                    <th className="w-[16%]">{t("Vùng mạng", "Network")}</th>
                    <th className="w-[8%]">VLAN</th>
                    <th className="w-[24%]">{t("Đã dùng", "Used")}</th>
                    <th className="w-[12%]">{t("Còn trống", "Available")}</th>
                    {canEditIp && <th className="w-[90px]" />}
                  </tr>
                </thead>
                <tbody>
                  {projectPrefixes.map((prefix) => {
                    const count = usedByPrefix.get(prefix.id)?.length ?? 0;
                    const usable = range(prefix.cidr)?.usable;
                    const share = usable ? count / usable : 0;
                    return (
                      <tr
                        key={prefix.id}
                        data-href=""
                        className={prefix.id === current?.id ? "is-selected" : ""}
                        onClick={() => setChosenId(prefix.id)}
                      >
                        <th>
                          <button type="button" className="mono cursor-pointer !font-medium">
                            {prefix.cidr}
                          </button>
                        </th>
                        <td>{prefix.note}</td>
                        <td>{networkName(prefix.network_id)}</td>
                        <td className="mono">{prefix.vlan}</td>
                        <td>
                          <span className="flex items-center gap-2.5">
                            <span className={`meter flex-1 ${share >= 0.8 ? "meter--high" : ""}`}>
                              <i style={{ width: `${Math.min(100, share * 100)}%` }} />
                            </span>
                            <span className="w-[74px] tabular-nums">
                              {count}
                              {usable !== undefined && ` / ${number(usable)}`}
                            </span>
                          </span>
                        </td>
                        <td className="tabular-nums">
                          {usable !== undefined && number(usable - count)}
                          {share >= 0.8 && (
                            <span className="ml-2">
                              <Status tone="warn">{t("Gần đầy", "High")}</Status>
                            </span>
                          )}
                        </td>
                        {canEditIp && (
                          <td className="text-right" onClick={(e) => e.stopPropagation()}>
                            <ActionButton
                              small
                              variant="quiet"
                              action={async () => {
                                await api("PATCH", `/prefixes/${prefix.id}`, {
                                  network_id: prefix.network_id,
                                  project_id: null,
                                  cidr: prefix.cidr,
                                  vlan: prefix.vlan,
                                  gateway: prefix.gateway,
                                  note: prefix.note,
                                  version: prefix.version,
                                });
                                await refresh();
                                toast(t(`Đã gỡ ${prefix.cidr} khỏi dự án`, `Unlinked ${prefix.cidr}`));
                              }}
                            >
                              {t("Gỡ", "Unlink")}
                            </ActionButton>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {current && ips.data && (
              <div className="border-t border-border pt-4">
                <IpAddresses
                  key={current.id}
                  prefix={current}
                  network={networkName(current.network_id)}
                  ips={usedByPrefix.get(current.id) ?? []}
                  editable={canEditIp}
                  highlightProjectId={project.id}
                  onEdit={() => setEditingPrefix(current)}
                />
              </div>
            )}
          </>
        ) : (
          <Empty title={t("Chưa có dải mạng riêng cho dự án", "No prefixes linked to this project yet")}>
            <span>
              {t(
                "Thêm dải mạng mới hoặc gán dải mạng có sẵn để theo dõi IP trống ngay trong cài đặt dự án.",
                "Add a new prefix or link an existing one to manage available IPs right inside project settings.",
              )}
            </span>
          </Empty>
        )}

        {projectServerIps.length > 0 && (
          <div className="border-t border-border pt-4">
            <h3 className="pb-2 text-[13px] font-semibold">
              {t(`IP đang dùng bởi server của dự án (${projectServerIps.length})`, `IPs used by project servers (${projectServerIps.length})`)}
            </h3>
            <IpTable ips={projectServerIps} editable={false} />
          </div>
        )}
      </div>

      {editingPrefix && (
        <PrefixDialog
          record={editingPrefix === "new" ? null : editingPrefix}
          defaultNetworkId={current?.network_id}
          fixedProjectId={project.id}
          onClose={() => setEditingPrefix(null)}
        />
      )}

      {attaching && (
        <Dialog draft={attachId} title={t("Gán dải mạng có sẵn vào dự án", "Link existing prefix to project")} onClose={() => setAttaching(false)}>
          <div className="flex flex-col gap-4">
            <div className="form-field">
              <label>{t("Chọn dải mạng", "Select prefix")}</label>
              <Dropdown
                value={attachId}
                options={unassignedPrefixes.map((p) => ({
                  value: p.id,
                  label: `${p.cidr}${p.note ? ` — ${p.note}` : ""} (${networkName(p.network_id)})`,
                }))}
                onChange={setAttachId}
              />
            </div>
            <div className="cluster justify-end">
              <Button dialogCancel>{t("Hủy", "Cancel")}</Button>
              <ActionButton variant="primary" disabled={!attachId} action={attachExisting}>
                {t("Gán vào dự án", "Link to project")}
              </ActionButton>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function ProjectLinksBar({ links }: { links: ProjectLink[] }) {
  const safeLinks = links.filter(({ url }) => {
    try {
      if (!/^https?:\/\/[^/?#]/i.test(url) || /[\s\\\p{Cc}]/u.test(url)) return false;
      const parsed = new URL(url);
      return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !!parsed.hostname && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  });
  if (!safeLinks.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {safeLinks.map((item, idx) => (
        <a
          key={`${item.url}-${idx}`}
          href={item.url}
          target="_blank"
          rel="noreferrer"
          className="proj-link-pill"
          title={item.url}
        >
          <Icon name={LINK_KIND_ICONS[item.kind] ?? "link"} size={13} />
          <span>{item.label}</span>
          <Icon name="externalLink" size={11} className="text-muted" />
        </a>
      ))}
    </div>
  );
}

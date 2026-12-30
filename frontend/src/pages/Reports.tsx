import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { api, exportReport } from "../api/client";
import { type Saved, useAssets, useContacts, useDomains, useFirewall, useIps, useIssues, useProjects, useRefresh, useServers, useServerServices, useTemplates, vulnerabilityListOptions } from "../api/queries";
import type { Column, Dataset, FileFormat, Filter, Operator, ReportDefinition, ReportField, ReportTemplate } from "../api/types";
import { Icon } from "../components/Icon";
import { toast } from "../components/toast";
import { ActionButton, Button, Dropdown, Empty, ErrorMessage, ExportMenu, IconButton, Loaded, Loading, Panel, SortTh, useSort } from "../components/ui";
import { number } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { datasetLabels, keep, reportChoices, reportPresets, show } from "../lib/report";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

const PAGE_SIZES = [15, 30, 50, 100] as const;
const MONO_FIELDS = new Set(["primary_ip", "ips", "address", "vmid", "ports", "port", "path", "serial", "tag", "employee_code", "username", "code", "mac", "config_path"]);
const noValue = (operator: Operator) => operator === "empty" || operator === "not_empty";

export function Reports() {
  const allowAccess = useMe().canViewAnySecrets();
  // Drop selections from a previous credential scope if access changes while this page is open.
  return <ReportEditor key={String(allowAccess)} allowAccess={allowAccess} />;
}

function ReportEditor({ allowAccess }: { allowAccess: boolean }) {
  const { lang, t } = useI18n();
  const { can } = useMe();
  const refresh = useRefresh();
  const [scope] = useProjectScope();
  const project = useProjects().data?.find((item) => item.id === scope)?.code;
  const templates = useTemplates();
  const fields = useQuery({ queryKey: ["report-fields", allowAccess], queryFn: () => api<Partial<Record<Dataset, ReportField[]>>>("GET", "/reports/fields"), staleTime: Infinity });
  const datasets = datasetLabels(lang);
  const availableFields = (dataset: Dataset) => {
    const list = fields.data?.[dataset] ?? [];
    return dataset === "servers" && !allowAccess ? list.filter(({ field }) => field !== "access") : list;
  };
  // Avoid loading and accidentally overwriting a shared template with restricted fields.
  const visibleTemplate = ({ definition }: ReportTemplate) =>
    allowAccess || definition.dataset !== "servers" || (
      definition.split_by !== "access" &&
      !definition.columns.some(({ field }) => field === "access") &&
      !definition.filters.some(({ field }) => field === "access")
    );
  const allPresets = reportPresets(lang).filter(visibleTemplate);
  const operators: Record<Operator, string> = {
    is: t("là", "is"),
    is_not: t("không phải", "is not"),
    contains: t("có chứa", "contains"),
    empty: t("để trống", "is empty"),
    not_empty: t("đã có", "is not empty"),
  };
  const [name, setName] = useState(() => allPresets[0]?.name ?? "");
  const [saved, setSaved] = useState<Saved<ReportTemplate> | null>(null);
  const [report, setReport] = useState<ReportDefinition>(() => allPresets[0]?.definition as ReportDefinition);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<FileFormat | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [previewQuery, setPreviewQuery] = useState("");
  const [previewPage, setPreviewPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(30);
  const nameRef = useRef<HTMLInputElement>(null);
  const headScrollRef = useRef<HTMLDivElement>(null);

  const startNewTemplate = () => {
    const dataset = report.dataset;
    const columns = availableFields(dataset).slice(0, 6);
    setSaved(null);
    setName(t("Mẫu báo cáo mới", "New report template"));
    setReport({ dataset, columns, filters: [], split_by: null });
    setError(null);
    requestAnimationFrame(() => {
      nameRef.current?.focus();
      nameRef.current?.select();
    });
  };

  const known = availableFields(report.dataset);
  const titleOf = (field: string) => known.find((item) => item.field === field)?.title ?? field;
  const hasProject = known.some((item) => item.field === "project");
  // The project chosen at the top of the screen narrows a report like every other list.
  const narrowed: ReportDefinition =
    project && hasProject && !report.filters.some((filter) => filter.field === "project")
      ? { ...report, filters: [...report.filters, { field: "project", operator: "is", value: project }] }
      : report;
  const rows = useRows(narrowed);
  const previewRows = useMemo(() => {
    if (!rows) return undefined;
    const needle = previewQuery.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((row) =>
      report.columns.some((col) => show(col.field, row[col.field], lang).toLowerCase().includes(needle)),
    );
  }, [rows, previewQuery, report.columns, lang]);
  const { sorted: sortedPreview, sort: previewSort, toggle: togglePreviewSort } = useSort(
    previewRows ?? [],
    (row, key: string) => show(key, row[key], lang),
  );
  const totalPages = previewRows ? Math.max(1, Math.ceil(sortedPreview.length / pageSize)) : 1;
  const safePage = Math.min(previewPage, totalPages - 1);
  const pageStart = safePage * pageSize;
  const visibleRows = previewRows ? sortedPreview.slice(pageStart, pageStart + pageSize) : [];

  const load = (template: ReportTemplate, record: Saved<ReportTemplate> | null) => {
    setName(template.name);
    setReport(template.definition);
    setSaved(record);
    setError(null);
  };
  const setColumns = (columns: Column[]) => setReport({ ...report, columns });
  const setFilter = (at: number, change: Partial<Filter>) =>
    setReport({ ...report, filters: report.filters.map((filter, index) => (index === at ? { ...filter, ...change } : filter)) });
  const move = (from: number, to: number) => {
    if (to < 0 || to >= report.columns.length) return;
    const columns = [...report.columns];
    columns.splice(to, 0, ...columns.splice(from, 1));
    setColumns(columns);
  };
  const run = async (format: FileFormat) => {
    setBusy(format);
    setError(null);
    try {
      await exportReport({ definition: narrowed, format }, name || t("Báo cáo", "Report"));
      toast(t(`Đã xuất ${name}`, `Exported ${name}`));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };
  const store = async (asNew: boolean) => {
    const body = { name, definition: report };
    if (saved && !asNew) await api("PATCH", `/report-templates/${saved.id}`, { ...body, version: saved.version });
    else await api("POST", "/report-templates", body);
    await refresh();
    const list = await api<Saved<ReportTemplate>[]>("GET", "/report-templates");
    setSaved(list.find((item) => item.name === name.trim()) ?? null);
    toast(t(`Đã lưu mẫu ${name}`, `Saved template ${name}`));
  };

  if (!fields.data) {
    return (
      <Panel>
        <h1>{t("Báo cáo", "Reports")}</h1>
        <Loaded query={fields}>{() => null}</Loaded>
      </Panel>
    );
  }
  const presets = allPresets.filter((preset) => fields.data[preset.definition.dataset]);
  const visibleTemplates = templates.data?.filter((template) => fields.data[template.definition.dataset] && visibleTemplate(template));
  return (
    <>
      <section className="panel report-list flex flex-none flex-col gap-3 p-4">
        <h1>{t("Báo cáo", "Reports")}</h1>
        <div>
          <h3 className="pb-1">{t("Có sẵn", "Presets")}</h3>
          {presets.map((preset) => (
            <button key={preset.name} type="button" className={`list-item ${!saved && name === preset.name ? "is-active" : ""}`} onClick={() => load(preset, null)}>
              {preset.name}
            </button>
          ))}
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3>{t("Mẫu của công ty", "Company templates")}</h3>
            {can("reports.edit") && (
              <IconButton small label={t("Tạo mẫu báo cáo mới", "Create new report template")} onClick={startNewTemplate}>
                <Icon name="plus" size={14} />
              </IconButton>
            )}
          </div>
          {visibleTemplates?.map((template) => (
            <button key={template.id} type="button" className={`list-item ${saved?.id === template.id ? "is-active" : ""}`} onClick={() => load(template, template)}>
              <span>
                {template.name}
                <span className="block text-muted">
                  {datasets[template.definition.dataset]}, {template.definition.columns.length} {t("cột", "columns")}
                </span>
              </span>
            </button>
          ))}
          {!visibleTemplates?.length && (
            <p className="py-1 text-[11.5px] leading-[1.45] text-muted opacity-75">
              {t("Chưa có mẫu riêng. Bấm + để tạo mới hoặc chỉnh cột rồi lưu mẫu.", "No custom templates yet. Click + to create one or edit columns and save.")}
            </p>
          )}
        </div>
      </section>
      <Panel className="!gap-5">
        <div className="cluster">
          <input
            ref={nameRef}
            className="input title-input flex-1"
            aria-label={t("Tên báo cáo", "Report name")}
            placeholder={t("Nhập tên mẫu báo cáo…", "Enter report template name…")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
          />
          {can("reports.edit") && (
            <div className="flex flex-wrap items-center gap-1.5">
              <ActionButton action={() => store(!saved)} disabled={!name.trim() || !report.columns.length}>
                <Icon name="save" size={14} />
                {t("Lưu mẫu", "Save")}
              </ActionButton>
              {saved && (
                <>
                  <ActionButton
                    action={() => store(true)}
                    disabled={!name.trim() || name.trim() === saved.name || !report.columns.length}
                    title={t("Đổi tên để lưu thành bản sao mới", "Rename to save as a new template")}
                  >
                    <Icon name="duplicate" size={14} />
                    {t("Lưu bản sao", "Save as new")}
                  </ActionButton>
                  <ActionButton
                    variant="quiet"
                    className="!px-2.5 text-danger hover:!bg-danger/10 hover:!text-danger"
                    title={t("Xóa mẫu này", "Delete template")}
                    aria-label={t("Xóa mẫu này", "Delete template")}
                    ask={t(`Xóa mẫu ${saved.name}?`, `Delete template ${saved.name}?`)}
                    action={async () => {
                      await api("DELETE", `/report-templates/${saved.id}?version=${saved.version}`);
                      await refresh();
                      setSaved(null);
                      toast(t("Đã xóa mẫu", "Template deleted"));
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </ActionButton>
                </>
              )}
              <span className="mx-1 hidden h-6 w-px bg-border sm:inline-block" aria-hidden="true" />
            </div>
          )}
          <ExportMenu variant="primary" busy={busy} disabled={!!busy || !report.columns.length} onExport={(fmt) => run(fmt)} />
        </div>
        <ErrorMessage error={error} />
        <div className="flex flex-wrap gap-x-8 gap-y-5">
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3">
            <div className="form-field">
              <label htmlFor="dataset">{t("Dữ liệu", "Dataset")}</label>
              <Dropdown
                id="dataset"
                value={report.dataset}
                options={(Object.keys(datasets) as Dataset[])
                  .filter((dataset) => fields.data[dataset])
                  .map((dataset) => ({ value: dataset, label: datasets[dataset] }))}
                onChange={(next) => {
                  const dataset = next as Dataset;
                  const columns = availableFields(dataset).slice(0, 6);
                  setReport({ dataset, columns, filters: [], split_by: null });
                  setSaved(null);
                }}
              />
            </div>
            <fieldset>
              <legend className="pb-1 font-semibold">{t("Chọn cột", "Select columns")}</legend>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-x-3">
                {known.map((field) => {
                  const on = report.columns.some((column) => column.field === field.field);
                  return (
                    <label key={field.field} className="flex min-w-0 cursor-pointer items-center gap-2 py-[3px]">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => setColumns(on ? report.columns.filter((column) => column.field !== field.field) : [...report.columns, { field: field.field, title: field.title }])}
                      />
                      <span className="truncate">{field.title}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </div>
          <div className="flex min-w-0 flex-[1_1_280px] flex-col">
            <h3 className="pb-1">{t("Thứ tự và tên cột trong file", "Column order and titles")}</h3>
            {report.columns.map((column, index) => (
              <div
                key={column.field}
                className={`report-column ${dragged === index ? "opacity-40" : ""}`}
                draggable
                onDragStart={() => setDragged(index)}
                onDragEnd={() => setDragged(null)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => dragged !== null && move(dragged, index)}
              >
                <span className="cursor-grab text-muted select-none" aria-hidden="true">
                  ⠿
                </span>
                <input
                  className="input !h-7"
                  aria-label={t(`Tên cột ${titleOf(column.field)}`, `Column title ${titleOf(column.field)}`)}
                  value={column.title}
                  // Dragging inside the text box should select text, not move the row.
                  draggable
                  onDragStart={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onChange={(event) => setColumns(report.columns.map((item, at) => (at === index ? { ...item, title: event.target.value } : item)))}
                />
                <IconButton small label={t(`Đưa ${column.title} lên`, `Move ${column.title} up`)} disabled={index === 0} onClick={() => move(index, index - 1)}>
                  <Icon name="up" />
                </IconButton>
                <IconButton small label={t(`Đưa ${column.title} xuống`, `Move ${column.title} down`)} disabled={index === report.columns.length - 1} onClick={() => move(index, index + 1)}>
                  <Icon name="up" className="rotate-180" />
                </IconButton>
              </div>
            ))}
            {!report.columns.length && <p className="text-muted">{t("Chọn ít nhất một cột.", "Select at least one column.")}</p>}
          </div>
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3">
            <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-subtle p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="!text-text">{t("Chỉ lấy dòng có", "Filter rows where")}</h3>
                  {report.filters.length > 0 && <span className="proj-count-pill">{report.filters.length}</span>}
                </div>
                <div className="flex items-center gap-1.5">
                  {report.filters.length > 1 && (
                    <button
                      type="button"
                      className="cursor-pointer border-0 bg-transparent px-1 text-[11.5px] text-muted hover:text-accent"
                      onClick={() => setReport({ ...report, filters: [] })}
                    >
                      {t("Xóa hết", "Clear all")}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={t("Thêm điều kiện", "Add filter")}
                    title={t("Thêm điều kiện lọc", "Add filter condition")}
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text transition-colors hover:border-accent hover:text-accent"
                    onClick={() =>
                      setReport({
                        ...report,
                        filters: [...report.filters, { field: known[0]?.field ?? "name", operator: "contains", value: "" }],
                      })
                    }
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </div>
              </div>

              {report.filters.length === 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    setReport({
                      ...report,
                      filters: [{ field: known[0]?.field ?? "name", operator: "contains", value: "" }],
                    })
                  }
                  className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border-strong bg-surface px-3 py-3.5 text-center transition-colors hover:border-accent hover:bg-hover"
                >
                  <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-text">
                    <Icon name="plus" size={13} className="text-accent" />
                    {t("Thêm điều kiện lọc", "Add filter condition")}
                  </span>
                  <span className="text-[11.5px] text-muted">
                    {t("Chưa có điều kiện — đang lấy tất cả các dòng", "No filters applied — all rows included")}
                  </span>
                </button>
              ) : (
                <div className="flex flex-col gap-2">
                  {report.filters.map((filter, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface p-1.5">
                      <Dropdown
                        compact
                        className="!w-[34%] flex-1"
                        aria-label={t("Cột cần lọc", "Filter column")}
                        value={filter.field}
                        options={known.map((field) => ({ value: field.field, label: field.title }))}
                        onChange={(next) => setFilter(index, { field: next, value: "" })}
                      />
                      <Dropdown
                        compact
                        className="!w-auto min-w-[100px]"
                        aria-label={t("Điều kiện", "Operator")}
                        value={filter.operator}
                        options={Object.entries(operators).map(([key, text]) => ({ value: key, label: text }))}
                        onChange={(next) => setFilter(index, { operator: next as Operator })}
                      />
                      {!noValue(filter.operator) && <FilterValue dataset={report.dataset} filter={filter} onChange={(value) => setFilter(index, { value })} />}
                      <IconButton small label={t("Bỏ điều kiện", "Remove filter")} onClick={() => setReport({ ...report, filters: report.filters.filter((_, at) => at !== index) })}>
                        <Icon name="close" />
                      </IconButton>
                    </div>
                  ))}
                </div>
              )}

              {project && hasProject && (
                <p className="text-[11.5px] text-muted">{t(`Đang lấy riêng dự án ${project}, theo dự án chọn ở thanh trên.`, `Filtered to project ${project} from the top bar.`)}</p>
              )}
            </div>
            <div className="form-field">
              <label htmlFor="split">{t("Chia sheet Excel theo", "Split Excel sheets by")}</label>
              <Dropdown
                id="split"
                value={report.split_by ?? ""}
                options={[
                  { value: "", label: t("Một sheet", "Single sheet") },
                  ...known.map((field) => ({ value: field.field, label: field.title })),
                ]}
                onChange={(next) => setReport({ ...report, split_by: next || null })}
              />
            </div>
          </div>
        </div>
        <section className="report-preview-card">
          <div className="report-preview__head">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="!text-[14px]">{t("Xem trước dữ liệu", "Data preview")}</h2>
              {previewRows && (
                <span className="proj-count-pill">
                  {number(previewRows.length)} {t("dòng", "rows")}
                </span>
              )}
              <span className="proj-count-pill">
                {report.columns.length} {t("cột", "cols")}
              </span>
              {report.split_by && (
                <span className="tag">
                  {t("Chia sheet:", "Split by:")} {titleOf(report.split_by)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                className="input !h-8 !w-[220px] !text-[12.5px]"
                type="search"
                aria-label={t("Lọc nhanh bản xem trước", "Quick filter preview")}
                placeholder={t("Lọc nhanh trong bảng…", "Quick filter rows…")}
                value={previewQuery}
                onChange={(event) => {
                  setPreviewQuery(event.target.value);
                  setPreviewPage(0);
                }}
              />
            </div>
          </div>

          {!previewRows ? (
            <div className="p-6">
              <Loading />
            </div>
          ) : previewRows.length && report.columns.length ? (
            <>
              <div ref={headScrollRef} className="report-preview__thead">
                <table
                  className="report-preview-table"
                  style={{ minWidth: `max(100%, ${44 + report.columns.length * 140}px)` }}
                >
                  <thead>
                    <tr>
                      <th className="report-preview__idx">#</th>
                      {report.columns.map((column) => (
                        <SortTh key={column.field} col={column.field} sort={previewSort} onSort={togglePreviewSort}>
                          {column.title || titleOf(column.field)}
                        </SortTh>
                      ))}
                    </tr>
                  </thead>
                </table>
              </div>
              <div
                className="report-preview__wrap scroll-hover"
                onScroll={(event) => {
                  if (headScrollRef.current) headScrollRef.current.scrollLeft = event.currentTarget.scrollLeft;
                }}
              >
                <table
                  className="report-preview-table"
                  style={{ minWidth: `max(100%, ${44 + report.columns.length * 140}px)` }}
                >
                  <tbody>
                    {visibleRows.map((row, index) => (
                      <tr key={String(row.id ?? pageStart + index)}>
                        <td className="report-preview__idx">{pageStart + index + 1}</td>
                        {report.columns.map((column) => (
                          <td key={column.field} className={MONO_FIELDS.has(column.field) ? "mono" : ""}>
                            {show(column.field, row[column.field], lang) || <span className="text-muted">–</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="report-preview__foot">
                <span className="text-muted">
                  {t(
                    `Đang hiện ${number(pageStart + 1)}–${number(Math.min(pageStart + pageSize, previewRows.length))} trong ${number(previewRows.length)} dòng`,
                    `Showing ${number(pageStart + 1)}–${number(Math.min(pageStart + pageSize, previewRows.length))} of ${number(previewRows.length)} rows`,
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[12px] text-muted">
                    <span>{t("Hiển thị", "Rows")}</span>
                    <Dropdown
                      compact
                      className="!w-[68px]"
                      aria-label={t("Số dòng mỗi trang", "Rows per page")}
                      value={String(pageSize)}
                      options={PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
                      onChange={(next) => {
                        setPageSize(Number(next));
                        setPreviewPage(0);
                      }}
                    />
                  </label>
                  {totalPages > 1 && (
                    <div className="flex items-center gap-1">
                      <Button
                        small
                        className="!w-7 !px-0"
                        aria-label={t("Trang trước", "Previous page")}
                        title={t("Trang trước", "Previous page")}
                        disabled={safePage === 0}
                        onClick={() => setPreviewPage(safePage - 1)}
                      >
                        <Icon name="right" size={14} className="rotate-180" />
                      </Button>
                      <span className="px-1.5 text-[12px] text-muted tabular-nums">
                        {safePage + 1}/{totalPages}
                      </span>
                      <Button
                        small
                        className="!w-7 !px-0"
                        aria-label={t("Trang sau", "Next page")}
                        title={t("Trang sau", "Next page")}
                        disabled={safePage >= totalPages - 1}
                        onClick={() => setPreviewPage(safePage + 1)}
                      >
                        <Icon name="right" size={14} />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="p-6">
              <Empty
                title={
                  !report.columns.length
                    ? t("Chưa chọn cột nào", "No columns selected")
                    : previewQuery.trim()
                      ? t("Không tìm thấy dòng khớp từ khóa lọc nhanh", "No rows match your quick filter")
                      : t("Không có dòng nào khớp điều kiện", "No rows match the current filters")
                }
              >
                {previewQuery.trim() && (
                  <Button small onClick={() => setPreviewQuery("")}>
                    {t("Xóa từ khóa lọc", "Clear filter")}
                  </Button>
                )}
              </Empty>
            </div>
          )}
        </section>
      </Panel>
    </>
  );
}

function FilterValue({ dataset, filter, onChange }: { dataset: Dataset; filter: Filter; onChange: (value: string) => void }) {
  const { lang, t } = useI18n();
  const choices = reportChoices(lang)[`${dataset}.${filter.field}`];
  if (choices && filter.operator !== "contains") {
    return (
      <Dropdown
        compact
        className="!w-auto min-w-[110px] flex-1"
        aria-label={t("Giá trị", "Value")}
        value={filter.value}
        options={[{ value: "", label: t("Chọn…", "Select…") }, ...choices.map(([key, name]) => ({ value: key, label: name }))]}
        onChange={onChange}
      />
    );
  }
  return <input className="input !h-7 !w-[90px] flex-1" aria-label={t("Giá trị", "Value")} value={filter.value} onChange={(event) => onChange(event.target.value)} />;
}

/** The preview uses the lists already on hand; the server builds the file itself. */
function useRows(report: ReportDefinition) {
  const { canViewSecrets } = useMe();
  const projects = useProjects().data;
  const serverRows = useServers().data;
  const servers = report.dataset === "servers"
    ? serverRows?.map((server) => !server.access || canViewSecrets(server.project_id) ? server : { ...server, access: "" })
    : undefined;
  const server_services = useServerServices(report.dataset === "server_services").data;
  const domains = useDomains().data;
  const firewall = useFirewall().data;
  const ips = useIps().data;
  const assets = useAssets().data;
  const contacts = useContacts().data;
  const issues = useIssues().data;
  const vulnerabilities = useQuery({ ...vulnerabilityListOptions(), enabled: report.dataset === "vulnerabilities" }).data;
  const data = {
    projects,
    servers,
    server_services,
    domains,
    firewall,
    ips,
    assets,
    contacts,
    issues,
    vulnerabilities,
  }[report.dataset] as Record<string, unknown>[] | undefined;
  return useMemo(() => data?.filter((row) => report.filters.every((filter) => keep(filter, row))), [data, report.filters]);
}

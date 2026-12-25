import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api, exportReport } from "../api/client";
import { type Saved, useAssets, useIps, useIssues, useProjects, useRefresh, useServers, useTemplates } from "../api/queries";
import type { Column, Dataset, FileFormat, Filter, Operator, ReportDefinition, ReportField, ReportTemplate } from "../api/types";
import { Icon } from "../components/Icon";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, ErrorMessage, IconButton, Loaded, Loading, Panel } from "../components/ui";
import { number } from "../lib/format";
import { DATASETS, PRESETS, REPORT_CHOICES, keep, show } from "../lib/report";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

const PREVIEW = 30;
const OPERATORS: Record<Operator, string> = {
  is: "là",
  is_not: "không phải",
  contains: "có chứa",
  empty: "để trống",
  not_empty: "đã có",
};
const noValue = (operator: Operator) => operator === "empty" || operator === "not_empty";

export function Reports() {
  const { can } = useMe();
  const refresh = useRefresh();
  const [scope] = useProjectScope();
  const project = useProjects().data?.find((item) => item.id === scope)?.code;
  const templates = useTemplates();
  const fields = useQuery({ queryKey: ["report-fields"], queryFn: () => api<Partial<Record<Dataset, ReportField[]>>>("GET", "/reports/fields"), staleTime: Infinity });
  const [name, setName] = useState(PRESETS[0]?.name ?? "");
  const [saved, setSaved] = useState<Saved<ReportTemplate> | null>(null);
  const [report, setReport] = useState<ReportDefinition>(PRESETS[0]?.definition as ReportDefinition);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<FileFormat | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);

  const known = fields.data?.[report.dataset] ?? [];
  const titleOf = (field: string) => known.find((item) => item.field === field)?.title ?? field;
  const hasProject = known.some((item) => item.field === "project");
  // The project chosen at the top of the screen narrows a report like every other list.
  const narrowed: ReportDefinition =
    project && hasProject && !report.filters.some((filter) => filter.field === "project")
      ? { ...report, filters: [...report.filters, { field: "project", operator: "is", value: project }] }
      : report;
  const rows = useRows(narrowed);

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
      await exportReport({ definition: narrowed, format }, name || "Báo cáo");
      toast(`Đã xuất ${name}`);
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
    toast(`Đã lưu mẫu ${name}`);
  };

  if (!fields.data) {
    return (
      <Panel>
        <h1>Báo cáo</h1>
        <Loaded query={fields}>{() => null}</Loaded>
      </Panel>
    );
  }
  const presets = PRESETS.filter((preset) => fields.data[preset.definition.dataset]);
  return (
    <>
      <section className="panel report-list flex flex-none flex-col gap-3 p-4">
        <h1>Báo cáo</h1>
        <div>
          <h3 className="pb-1">Có sẵn</h3>
          {presets.map((preset) => (
            <button key={preset.name} type="button" className={`list-item ${!saved && name === preset.name ? "is-active" : ""}`} onClick={() => load(preset, null)}>
              {preset.name}
            </button>
          ))}
        </div>
        <div>
          <h3 className="pb-1">Mẫu của công ty</h3>
          {templates.data
            ?.filter((template) => fields.data[template.definition.dataset])
            .map((template) => (
              <button key={template.id} type="button" className={`list-item ${saved?.id === template.id ? "is-active" : ""}`} onClick={() => load(template, template)}>
                <span>
                  {template.name}
                  <span className="block text-muted">
                    {DATASETS[template.definition.dataset]}, {template.definition.columns.length} cột
                  </span>
                </span>
              </button>
            ))}
          {!templates.data?.length && <p className="py-1 text-muted">Chỉnh cột và bộ lọc, rồi lưu thành mẫu để cả nhóm dùng lại.</p>}
        </div>
      </section>
      <Panel className="!gap-5">
        <div className="cluster">
          <input className="input title-input flex-1" aria-label="Tên báo cáo" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} />
          <Button variant="primary" disabled={!!busy || !report.columns.length} onClick={() => run("xlsx")}>
            {busy === "xlsx" ? "Đang xuất…" : "Xuất Excel"}
          </Button>
          <Button disabled={!!busy || !report.columns.length} onClick={() => run("csv")}>
            {busy === "csv" ? "Đang xuất…" : "Xuất CSV"}
          </Button>
        </div>
        <ErrorMessage error={error} />
        <div className="flex flex-wrap gap-x-8 gap-y-5">
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3">
            <div className="form-field">
              <label htmlFor="dataset">Dữ liệu</label>
              <select
                id="dataset"
                className="input"
                value={report.dataset}
                onChange={(event) => {
                  const dataset = event.target.value as Dataset;
                  const columns = (fields.data[dataset] ?? []).slice(0, 6);
                  setReport({ dataset, columns, filters: [], split_by: null });
                  setSaved(null);
                }}
              >
                {(Object.keys(DATASETS) as Dataset[])
                  .filter((dataset) => fields.data[dataset])
                  .map((dataset) => (
                    <option key={dataset} value={dataset}>
                      {DATASETS[dataset]}
                    </option>
                  ))}
              </select>
            </div>
            <fieldset>
              <legend className="pb-1 font-semibold">Chọn cột</legend>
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
            <h3 className="pb-1">Thứ tự và tên cột trong file</h3>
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
                  aria-label={`Tên cột ${titleOf(column.field)}`}
                  value={column.title}
                  // Dragging inside the text box should select text, not move the row.
                  draggable
                  onDragStart={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onChange={(event) => setColumns(report.columns.map((item, at) => (at === index ? { ...item, title: event.target.value } : item)))}
                />
                <IconButton small label={`Đưa ${column.title} lên`} disabled={index === 0} onClick={() => move(index, index - 1)}>
                  <Icon name="up" />
                </IconButton>
                <IconButton small label={`Đưa ${column.title} xuống`} disabled={index === report.columns.length - 1} onClick={() => move(index, index + 1)}>
                  <Icon name="up" className="rotate-180" />
                </IconButton>
              </div>
            ))}
            {!report.columns.length && <p className="text-muted">Chọn ít nhất một cột.</p>}
          </div>
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-2">
            <h3>Chỉ lấy dòng có</h3>
            {report.filters.map((filter, index) => (
              <div key={index} className="flex flex-wrap items-center gap-1.5">
                <select className="input !h-7 !w-[34%] flex-1" aria-label="Cột cần lọc" value={filter.field} onChange={(event) => setFilter(index, { field: event.target.value, value: "" })}>
                  {known.map((field) => (
                    <option key={field.field} value={field.field}>
                      {field.title}
                    </option>
                  ))}
                </select>
                <select className="input !h-7 !w-auto" aria-label="Điều kiện" value={filter.operator} onChange={(event) => setFilter(index, { operator: event.target.value as Operator })}>
                  {Object.entries(OPERATORS).map(([key, text]) => (
                    <option key={key} value={key}>
                      {text}
                    </option>
                  ))}
                </select>
                {!noValue(filter.operator) && <FilterValue dataset={report.dataset} filter={filter} onChange={(value) => setFilter(index, { value })} />}
                <IconButton small label="Bỏ điều kiện" onClick={() => setReport({ ...report, filters: report.filters.filter((_, at) => at !== index) })}>
                  <Icon name="close" />
                </IconButton>
              </div>
            ))}
            <Button small className="self-start" onClick={() => setReport({ ...report, filters: [...report.filters, { field: known[0]?.field ?? "name", operator: "contains", value: "" }] })}>
              Thêm điều kiện
            </Button>
            {project && hasProject && <p className="text-muted">Đang lấy riêng dự án {project}, theo dự án chọn ở thanh trên.</p>}
            <div className="form-field pt-2">
              <label htmlFor="split">Chia sheet Excel theo</label>
              <select id="split" className="input" value={report.split_by ?? ""} onChange={(event) => setReport({ ...report, split_by: event.target.value || null })}>
                <option value="">Một sheet</option>
                {known.map((field) => (
                  <option key={field.field} value={field.field}>
                    {field.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        {can("reports.edit") && (
          <div className="cluster">
            {saved && <ActionButton action={() => store(false)}>Lưu mẫu</ActionButton>}
            <ActionButton action={() => store(true)} disabled={!name.trim() || name.trim() === saved?.name}>
              {saved ? "Lưu thành mẫu mới" : "Lưu mẫu"}
            </ActionButton>
            {saved && (
              <ActionButton
                variant="danger"
                ask={`Xóa mẫu ${saved.name}?`}
                action={async () => {
                  await api("DELETE", `/report-templates/${saved.id}?version=${saved.version}`);
                  await refresh();
                  setSaved(null);
                  toast("Đã xóa mẫu");
                }}
              >
                Xóa mẫu
              </ActionButton>
            )}
          </div>
        )}
        <div className="border-t border-border pt-4">
          <h2 className="pb-2">
            Xem trước{" "}
            {rows && (
              <span className="!text-[13px] !font-normal text-muted">
                {number(rows.length)} dòng{rows.length > PREVIEW && `, hiện ${PREVIEW} dòng đầu`}
              </span>
            )}
          </h2>
          {!rows ? (
            <Loading />
          ) : rows.length && report.columns.length ? (
            <div className="overflow-x-auto">
              <table className="table table--auto">
                <thead>
                  <tr>
                    {report.columns.map((column) => (
                      <th key={column.field}>{column.title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, PREVIEW).map((row, index) => (
                    <tr key={String(row.id ?? index)}>
                      {report.columns.map((column) => (
                        <td key={column.field} className={["primary_ip", "ips", "address", "vmid"].includes(column.field) ? "mono" : ""}>
                          {show(column.field, row[column.field]) || <span className="text-muted">–</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="Không có dòng nào khớp điều kiện" />
          )}
        </div>
      </Panel>
    </>
  );
}

function FilterValue({ dataset, filter, onChange }: { dataset: Dataset; filter: Filter; onChange: (value: string) => void }) {
  const choices = REPORT_CHOICES[`${dataset}.${filter.field}`];
  if (choices && filter.operator !== "contains") {
    return (
      <select className="input !h-7 !w-auto flex-1" aria-label="Giá trị" value={filter.value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Chọn…</option>
        {choices.map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    );
  }
  return <input className="input !h-7 !w-[90px] flex-1" aria-label="Giá trị" value={filter.value} onChange={(event) => onChange(event.target.value)} />;
}

/** The preview uses the lists already on hand; the server builds the file itself. */
function useRows(report: ReportDefinition) {
  const servers = useServers().data;
  const ips = useIps().data;
  const assets = useAssets().data;
  const issues = useIssues().data;
  const data = { servers, ips, assets, issues }[report.dataset] as Record<string, unknown>[] | undefined;
  return useMemo(() => data?.filter((row) => report.filters.every((filter) => keep(filter, row))), [data, report.filters]);
}

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { useRefresh } from "../api/queries";
import type { CompletenessField, CompletenessMark, CompletenessMarkInput, CompletenessReport, CompletenessSection, CompletenessSummary } from "../api/types";
import { number } from "../lib/format";
import { useT } from "../lib/i18n";
import { useMe } from "../me";
import { toast } from "./toast";
import { ActionButton, Button, Dialog, ErrorMessage, Field, Form } from "./ui";

type T = ReturnType<typeof useT>;

/** Scores of every active project the viewer can see, by project id. */
export const useCompletenessScores = () =>
  useQuery({
    queryKey: ["completeness"],
    queryFn: () => api<Record<string, CompletenessSummary>>("GET", "/completeness"),
    staleTime: 15_000,
  });

/**
 * How much of a project is still to be filled in, in words. A bare percentage says nothing on its own.
 * `summary` is undefined while loading and for archived projects, which are not checked.
 */
export function CompletenessLabel({ summary }: { summary: CompletenessSummary | undefined }) {
  const t = useT();
  if (!summary) return null;
  const { score, missing } = summary;
  if (score === null) return <span className="text-[12.5px] font-normal text-muted">—<span className="sr-only">{t("Không có mục nào áp dụng", "Nothing applies")}</span></span>;
  if (!missing) return <span className="text-[12.5px] font-normal whitespace-nowrap text-muted">{t("Đủ thông tin", "Complete")}</span>;
  return (
    <span
      className="text-[12.5px] font-normal whitespace-nowrap tabular-nums text-text underline decoration-border-strong decoration-dotted underline-offset-4 hover:text-accent"
      title={t(`Đã khai báo ${score}% thông tin cần có. Bấm để xem còn thiếu gì.`, `${score}% of the expected details are filled in. Click to see what is missing.`)}
    >
      {t(`Thiếu ${number(missing)} thông tin`, `${number(missing)} ${missing === 1 ? "detail" : "details"} missing`)}
    </span>
  );
}

function Bar({ score }: { score: number | null }) {
  return (
    <span aria-hidden="true" className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-border">
      <span className={`block h-full rounded-full ${(score ?? 0) >= 90 ? "bg-ok" : "bg-warn"}`} style={{ width: `${score ?? 0}%` }} />
    </span>
  );
}

/** What each check asks for, worded as the thing still to fill in. */
const labels = (t: T): Record<CompletenessField, string> => ({
  owner: t("Owner của dự án", "Project owner"),
  bo: t("BO hạ tầng", "Infra BO"),
  map: t("Sơ đồ server", "Server map"),
  docs: t("Tài liệu vận hành đã xuất bản, mọi thành viên đọc được", "Published ops doc that every member can read"),
  contacts: t("Người phụ trách còn hoạt động", "Contacts who are still active"),
  ip: t("Địa chỉ IP", "IP address"),
  cloud_network: t("VPC hoặc security group", "VPC or security group"),
  os: t("Hệ điều hành", "Operating system"),
  cpu: "CPU",
  ram: "RAM",
  disk: t("Ổ đĩa", "Disk"),
  ports: t("Port hoặc luật security group", "Ports or security group rules"),
  review: t("Rà soát đúng hạn", "Review up to date"),
  expiry: t("Ngày hết hạn", "Expiry date"),
});

const sections = (t: T): Record<CompletenessSection, string> => ({
  project: t("Dự án", "Project"),
  servers: t("Server", "Servers"),
  domains: t("Domain, SSL, license", "Domains, SSL, licenses"),
});

const SPECS: CompletenessField[] = ["os", "cpu", "ram", "disk"];
/** How many records a check lists before "show all". */
const SHORT = 5;

type Named = { id: string; name: string };
type Target = { field: CompletenessField; record: string | null };

/** The project's score, what is missing with a link to fill it in, and what was marked not applicable. */
export function CompletenessCard({ projectId, servers, domains, defaultOpen = false, onCreateMap }: {
  projectId: string;
  servers: Named[];
  domains: Named[];
  defaultOpen?: boolean;
  /** Opens the new map dialog. Leave out for people who cannot create one. */
  onCreateMap?: () => void;
}) {
  const t = useT();
  const refresh = useRefresh();
  const { canManageProject, canEditServers, canManageProjectDocs } = useMe();
  const [open, setOpen] = useState(defaultOpen);
  const [marking, setMarking] = useState<Target | null>(null);
  const listId = useId();
  const report = useQuery({
    queryKey: ["completeness", projectId],
    queryFn: () => api<CompletenessReport>("GET", `/projects/${projectId}/completeness`),
    staleTime: 15_000,
  });
  const { data } = report;
  const name = labels(t);
  const manage = canManageProject(projectId);
  const names = new Map([...servers, ...domains].map((record) => [record.id, record.name]));
  const save = (input: CompletenessMarkInput) => api("PUT", `/projects/${projectId}/completeness`, input);

  const link = ({ field, record }: Target): string | null => {
    const project = `/projects/${projectId}`;
    if (field === "expiry") return `${project}?domain=${record}`;
    if (record) {
      if (field === "review" || !canEditServers(projectId)) return `/servers/${record}`;
      return `/servers/${record}/edit?section=${SPECS.includes(field) ? "specs" : "network"}`;
    }
    if (field === "docs") return canManageProjectDocs(projectId) ? `${project}?tab=docs` : null;
    return field !== "map" && manage ? `${project}?tab=settings` : null;
  };

  const gaps = new Map<CompletenessField, (string | null)[]>();
  for (const { field, record } of data?.missing ?? []) gaps.set(field, [...(gaps.get(field) ?? []), record]);
  const details = !!data && (data.missing.length > 0 || data.marks.length > 0);

  return (
    <section className="profile-card" aria-labelledby={`${listId}-title`}>
      <div className="profile-card__head">
        <h2 id={`${listId}-title`}>{t("Mức đầy đủ dữ liệu", "Data completeness")}</h2>
        <Button small variant="quiet" className={details ? "" : "invisible"} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          {open
            ? t("Thu gọn", "Hide")
            : data?.missing.length
              ? t(`Xem ${number(data.missing.length)} mục còn thiếu`, `Show ${number(data.missing.length)} missing`)
              : t("Xem mục không áp dụng", "Show not applicable")}
        </Button>
      </div>
      <div className="profile-card__body flex flex-col gap-3">
        {/* Same height while loading, so the cards below stay put. */}
        <div className="flex min-h-[44px] flex-wrap items-center gap-x-5 gap-y-2">
          {data ? (
            <>
              <span className="flex min-w-[150px] flex-1 items-center gap-3">
                <b className="text-[20px] leading-6 tabular-nums">{data.score === null ? "—" : `${data.score}%`}</b>
                <Bar score={data.score} />
              </span>
              <span className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted">
                {data.sections.length
                  ? data.sections.map(({ section, passed, applicable }) => (
                    <span key={section}>{sections(t)[section]} <b className="tabular-nums text-text">{number(passed)}/{number(applicable)}</b></span>
                  ))
                  : t("Không có mục nào áp dụng", "Nothing applies")}
              </span>
            </>
          ) : report.error ? <ErrorMessage error={report.error} /> : <span role="status" className="skeleton w-full"><span className="sr-only">{t("Đang tải…", "Loading…")}</span></span>}
        </div>
        {open && details && (
          <div id={listId} className="flex flex-col gap-4 border-t border-border pt-3">
            <p className="text-[12.5px] text-muted">
              {t(
                "Điểm là trung bình của các phần có mục áp dụng, mỗi phần tính bằng số mục đã có trên số mục áp dụng.",
                "The score averages the parts that apply. Each part is what is filled in out of what applies.",
              )}
            </p>
            {[...gaps].map(([field, records]) => (
              <Gap
                key={field}
                label={name[field]}
                records={records}
                nameOf={(id) => names.get(id) ?? "…"}
                linkOf={(record) => link({ field, record })}
                onFill={field === "map" ? onCreateMap : undefined}
                onMark={manage ? (record) => setMarking({ field, record }) : undefined}
              />
            ))}
            {data.marks.length > 0 && (
              <div className="flex flex-col gap-1">
                <h3 className="text-[12.5px] font-semibold text-muted">{t("Đã đánh dấu không áp dụng", "Marked not applicable")}</h3>
                {data.marks.map((mark) => (
                  <Marked
                    key={`${mark.field}:${mark.record}`}
                    mark={mark}
                    label={name[mark.field]}
                    scope={mark.record ? (names.get(mark.record) ?? "…") : t("cả dự án", "whole project")}
                    onUndo={manage ? async () => {
                      await save({ field: mark.field, record: mark.record, not_applicable: false, reason: "" });
                      await refresh();
                      toast(t("Đã tính lại mục này", "This check counts again"));
                    } : undefined}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {marking && (
        <Dialog title={t("Đánh dấu không áp dụng", "Mark as not applicable")} onClose={() => setMarking(null)}>
          <Form
            submit={t("Không áp dụng", "Not applicable")}
            actions={<Button dialogCancel onClick={() => setMarking(null)}>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async (values, saved) => {
              await save({ ...marking, not_applicable: true, reason: values.reason ?? "" });
              saved();
              await refresh();
              setMarking(null);
              toast(t("Đã bỏ mục này khỏi điểm", "This check no longer counts"));
            }}
          >
            <p>
              <b>{name[marking.field]}</b> · {marking.record ? (names.get(marking.record) ?? "…") : t("cả dự án", "whole project")}
            </p>
            <p className="text-muted">{t("Mục này sẽ không tính vào điểm. Bạn có thể hoàn tác bất cứ lúc nào.", "This check will not count towards the score. You can undo it at any time.")}</p>
            <Field
              name="reason"
              label={t("Lý do (không bắt buộc)", "Reason (optional)")}
              maxLength={500}
              hint={t("Chỉ người sửa được dự án này đọc được.", "Only people who can edit this project can read it.")}
            />
          </Form>
        </Dialog>
      )}
    </section>
  );
}

function Gap({ label, records, nameOf, linkOf, onFill, onMark }: {
  label: string;
  records: (string | null)[];
  nameOf: (id: string) => string;
  linkOf: (record: string | null) => string | null;
  onFill?: () => void;
  onMark?: (record: string | null) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const ids = records.filter((record) => record !== null);
  const to = ids.length ? null : linkOf(null);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 font-medium">{label}</span>
        {ids.length > 0 && <span className="proj-count-pill">{number(ids.length)}</span>}
        <span className="flex-1" />
        {to && <Link className="link text-[12.5px]" to={to}>{t("Cập nhật", "Update")}</Link>}
        {onFill && <button type="button" className="link text-[12.5px]" onClick={onFill}>{t("Tạo", "Create")}</button>}
        {onMark && (
          <Button small variant="quiet" aria-label={t(`Không áp dụng cho cả dự án: ${label}`, `Not applicable to the whole project: ${label}`)} onClick={() => onMark(null)}>
            {ids.length ? t("Không áp dụng cho cả dự án", "N/A for whole project") : t("Không áp dụng", "Not applicable")}
          </Button>
        )}
      </div>
      {ids.length > 0 && (
        <ul className={`m-0 mt-1 list-none border-l-2 border-border p-0 pl-3 ${all ? "scroll-hover max-h-[320px] overflow-y-auto" : ""}`}>
          {(all ? ids : ids.slice(0, SHORT)).map((id) => (
            <li key={id} className="flex min-h-[28px] items-center gap-2">
              <Link className="link min-w-0 truncate" to={linkOf(id) ?? ""}>{nameOf(id)}</Link>
              <span className="flex-1" />
              {onMark && (
                <Button small variant="quiet" aria-label={t(`Không áp dụng cho ${nameOf(id)}: ${label}`, `Not applicable to ${nameOf(id)}: ${label}`)} onClick={() => onMark(id)}>
                  {t("Không áp dụng", "N/A")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ids.length > SHORT && (
        <button type="button" className="link pl-3.5 text-[12.5px]" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Thu gọn", "Show fewer") : t(`Xem tất cả ${number(ids.length)}`, `Show all ${number(ids.length)}`)}
        </button>
      )}
    </div>
  );
}

function Marked({ mark, label, scope, onUndo }: { mark: CompletenessMark; label: string; scope: string; onUndo?: () => Promise<void> }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {label} · {scope}
        {mark.reason && <span className="text-muted"> · {mark.reason}</span>}
      </span>
      {onUndo && <ActionButton small variant="quiet" aria-label={t(`Hoàn tác: ${label}, ${scope}`, `Undo: ${label}, ${scope}`)} action={onUndo}>{t("Hoàn tác", "Undo")}</ActionButton>}
    </div>
  );
}

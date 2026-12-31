import { expiryIcon, healthIcon } from "../lib/monitor";
import { memo, useState } from "react";
import { Link } from "react-router";
import { number } from "../lib/format";
import { ApiError } from "../api/client";
import { useIssueSources } from "../api/queries";
import type { ProjectRow, ServerRow } from "../api/types";
import { useI18n, type useT } from "../lib/i18n";
import { useMe } from "../me";
import { workGroups, workStages, type WorkRow, type WorkStage } from "../lib/worklist";
import { Icon } from "./Icon";
import { Button, Dialog, Tabs } from "./ui";

/** A deadline this close stands out. */
const CLOSE_DAYS = 14;

/** What needs doing: one line each, most urgent first. */
export const WorkList = memo(function WorkList({ scope, servers, projects }: { scope: string; servers?: ServerRow[]; projects?: ProjectRow[] }) {
  const { lang, t } = useI18n();
  const { canEditServers, canManageProject } = useMe();
  const { issues, domains, data } = useIssueSources(true, scope);
  const failed = [issues, domains].filter((query) => query.error);
  const unavailable = failed.length === 2;
  const pending = issues.isPending || domains.isPending;
  const retrying = failed.some((query) => query.isFetching);
  const groups = workGroups(data, { servers: servers ?? [], projects: projects ?? [], access: { canEditServers, canManageProject }, lang });
  const [picked, setPicked] = useState<WorkStage | null>(null);
  const title = t("Tên miền & SSL cần xử lý", "Domains & SSL to do");
  const stages = workStages(groups);
  const names: [WorkStage, string][] = [
    ["down", t("Đang lỗi", "Down")],
    ["overdue", t("Cert hết hạn", "Cert expired")],
    ["soon", t("Cert sắp hết hạn", "Cert expiring")],
  ];
  if (stages.update.length) names.push(["update", t("Cần cập nhật", "Needs an update")]);
  const tabs = names.filter(([key]) => stages[key].length);
  const stage = picked && stages[picked].length ? picked : tabs[0]?.[0];
  const [kind, setKind] = useState("");
  const close = () => { setPicked(null); setKind(""); };
  const stageRows = stage ? stages[stage] : [];
  const typeKey = (row: WorkRow) => row.issue.issue === "domain_down" ? row.what : row.issue.issue;
  const types = new Map<string, { label: string; count: number }>();
  for (const row of stageRows) {
    const key = typeKey(row);
    types.set(key, { label: row.what, count: (types.get(key)?.count ?? 0) + 1 });
  }
  const filter = types.has(kind) ? kind : "";
  const rows = filter ? stageRows.filter((row) => typeKey(row) === filter) : stageRows;
  return (
    <>
      <div className="proj-stat work-card">
        <div className="proj-stat__head">
          <span>
            {title}
            {stage && pending && <span className="font-normal" role="status"> · {t("đang tải thêm…", "loading more…")}</span>}
          </span>
          <span className="proj-stat__icon"><Icon name="list" size={12} /></span>
        </div>
        {stage ? (
          <div className="proj-stat__metrics work-card__body">
            {names.map(([key, name]) => {
              const count = stages[key].length;
              const tone = !count ? "text-muted" : key === "overdue" || key === "down" ? "text-error" : key === "soon" ? "text-warn" : "";
              const metric = (
                <>
                  <span className={`proj-stat__val ${tone}`}>{number(count)}</span>
                  <span className="proj-stat__sub inline-flex items-center gap-1">
                    <Icon name={key === "down" ? healthIcon("down") : expiryIcon(key === "overdue" ? -1 : 0)} size={14} className={tone} />
                    {name}
                  </span>
                </>
              );
              return count ? (
                <button
                  key={key}
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={t(`${name}: ${number(count)} việc`, `${name}: ${number(count)} ${count === 1 ? "item" : "items"}`)}
                  onClick={() => setPicked(key)}
                >
                  {metric}
                </button>
              ) : <div key={key}>{metric}</div>;
            })}
          </div>
        ) : (
          <div className="work-card__body flex flex-col justify-center gap-1">
            {unavailable ? (
              <>
                <b className="text-[13px]">{t("Chưa tải được dữ liệu", "Could not load data")}</b>
                <span className="proj-stat__sub">{loadError(issues.error, domains.error, t)}</span>
              </>
            ) : pending ? (
              <div role="status" className="flex flex-col gap-2">
                <span className="sr-only">{t("Đang tải…", "Loading…")}</span>
                <span className="skeleton w-3/4" aria-hidden="true" />
                <span className="skeleton w-1/2" aria-hidden="true" />
              </div>
            ) : failed.length ? null : (
              <div className="flex items-center gap-2">
                <Icon name="check" size={18} className="flex-none text-ok" />
                {t("Tên miền & SSL đều ổn", "All domains & SSL are fine")}
              </div>
            )}
          </div>
        )}
        {!!failed.length && (
          <div className="work-card__notice">
            <span className="proj-stat__sub" role="status">
              {unavailable ? t("Thiếu hạn SSL và trạng thái", "SSL dates and status unavailable")
                : issues.error ? t("Thiếu hạn SSL", "SSL dates unavailable")
                : t("Thiếu trạng thái và một phần hạn SSL", "Domain status and some SSL dates unavailable")}
            </span>
            <Button small variant="quiet" disabled={retrying} onClick={() => void Promise.all(failed.map((query) => query.refetch()))}>
              {t("Thử lại", "Retry")}
            </Button>
          </div>
        )}
      </div>
      {picked && stage && (
        <Dialog title={title} className="work-dialog" wide dirty={false} onClose={close}>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Tabs
              label={t("Nhóm việc cần làm", "To-do stage")}
              value={stage}
              onChange={(key) => { setPicked(key); setKind(""); }}
              items={tabs.map(([key, name]) => [key, name, stages[key].length])}
            />
            <select
              aria-label={t("Loại việc", "Issue type")}
              className="input ml-auto !w-auto max-w-full max-sm:!w-full"
              value={filter}
              onChange={(event) => { setKind(event.target.value); }}
            >
              <option value="">{t("Tất cả loại", "All types")} ({number(stageRows.length)})</option>
              {[...types].map(([key, type]) => (
                <option key={key} value={key}>{type.label} ({number(type.count)})</option>
              ))}
            </select>
          </div>
          <ul className="work-list">
            {rows.map((row) => <li key={row.key}><Row row={row} stage={stage} onNavigate={close} /></li>)}
          </ul>
        </Dialog>
      )}
    </>
  );
});

function Row({ row, stage, onNavigate }: { row: WorkRow; stage: WorkStage; onNavigate: () => void }) {
  const { issue, project, owner, note, days, what, to } = row;
  const who = [project, owner].filter(Boolean).join(" · ");
  const tone = stage === "overdue" || stage === "down" ? "font-medium text-error" : stage === "soon" && days! <= CLOSE_DAYS ? "font-medium text-error" : "text-muted";
  const body = (
    <>
      <span className="work-row__name font-medium" title={issue.name}>{issue.name}</span>
      <span className="work-row__what flex gap-1.5" title={what}>
        <Icon name={stage === "down" ? healthIcon("down", issue.stopped) : expiryIcon(days ?? 0)}
          className={`mt-0.5 flex-none ${stage === "soon" && days! > 14 ? "text-warn" : "text-error"}`} />
        {what}
      </span>
      {/* An inactive contact is already named as the owner. */}
      <span className={`work-row__when tabular-nums ${tone}`} title={note}>{note === row.ownerName ? "" : note}</span>
      <span className="work-row__who text-muted" title={[project, row.ownerName].filter(Boolean).join(" · ")}>{who}</span>
    </>
  );
  return to
    ? <Link to={to} onClick={onNavigate} className="work-row text-inherit no-underline hover:bg-hover">{body}</Link>
    : <div className="work-row">{body}</div>;
}

function loadError(issuesError: Error | null, domainsError: Error | null, t: ReturnType<typeof useT>) {
  const codes = [issuesError, domainsError].map((error) => error instanceof ApiError ? error.code : "");
  if (codes.every((code) => code === "network")) return t("Không kết nối được tới máy chủ.", "Unable to reach the server.");
  if (codes.every((code) => code === "forbidden")) return t("Bạn không có quyền xem dữ liệu này.", "You don't have permission to view this data.");
  if (codes.includes("internal")) return t("Hệ thống gặp lỗi. Hãy thử lại sau.", "The system encountered an error. Please try again later.");
  return t("Hãy thử lại sau.", "Please try again later.");
}

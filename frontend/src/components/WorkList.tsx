import { expiryIcon, healthIcon } from "../lib/monitor";
import { useState } from "react";
import { Link } from "react-router";
import { number } from "../lib/format";
import { useT } from "../lib/i18n";
import { workStages, type WorkGroup, type WorkRow, type WorkStage } from "../lib/worklist";
import { Icon } from "./Icon";
import { Dialog, Tabs } from "./ui";

/** A deadline this close stands out. */
const CLOSE_DAYS = 14;

/** What needs doing: one line each, most urgent first. */
export function WorkList({ groups }: { groups: WorkGroup[] }) {
  const t = useT();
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
      <div className="proj-stat">
        <div className="proj-stat__head">
          <span>{title}</span>
          <span className="proj-stat__icon"><Icon name="list" size={12} /></span>
        </div>
        {!stage ? (
          <div className="flex min-h-11 items-center gap-2">
            <Icon name="check" size={18} className="flex-none text-ok" />
            {t("Tên miền & SSL đều ổn", "All domains & SSL are fine")}
          </div>
        ) : (
          <div className="proj-stat__metrics">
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
}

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

/** Stands in for the whole page, so nothing below the list moves once it is filled. */
export function WorkListSkeleton() {
  const t = useT();
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{t("Đang tải…", "Loading…")}</span>
      <div className="proj-stats" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="proj-stat">
            <div className="proj-stat__head h-6"><span className="skeleton w-1/2" /></div>
            <div className="flex min-h-11 flex-col justify-around">
              <span className="skeleton w-3/4" />
              <span className="skeleton w-1/2" />
            </div>
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="panel flex flex-col gap-4 px-5 py-4">
        {Array.from({ length: 8 }, (_, row) => <span key={row} className="skeleton" style={{ width: `${88 - ((row * 17) % 40)}%` }} />)}
      </div>
    </div>
  );
}

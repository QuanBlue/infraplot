import { useState } from "react";
import { Link } from "react-router";
import { number } from "../lib/format";
import { useT } from "../lib/i18n";
import { workStages, type WorkGroup, type WorkRow, type WorkStage } from "../lib/worklist";
import { Icon } from "./Icon";
import { Tabs } from "./ui";

/** How many items show before "show all". */
const SHORT = 5;
/** A deadline this close stands out. */
const CLOSE_DAYS = 7;

/** What needs doing: one line each, most urgent first. */
export function WorkList({ groups }: { groups: WorkGroup[] }) {
  const t = useT();
  const [picked, setPicked] = useState<WorkStage | null>(null);
  const [all, setAll] = useState(false);
  const stages = workStages(groups);
  const names: [WorkStage, string][] = [
    ["overdue", t("Quá hạn", "Overdue")],
    ["soon", t("Sắp đến hạn", "Due soon")],
    ["update", t("Cần cập nhật", "Needs an update")],
  ];
  const tabs = names.filter(([key]) => stages[key].length);
  const stage = picked && stages[picked].length ? picked : tabs[0]?.[0];
  const [kind, setKind] = useState("");
  const stageRows = stage ? stages[stage] : [];
  const types = new Map<string, { label: string; count: number }>();
  for (const row of stageRows) {
    const key = row.issue.issue;
    types.set(key, { label: row.what, count: (types.get(key)?.count ?? 0) + 1 });
  }
  const filter = types.has(kind) ? kind : "";
  const rows = filter ? stageRows.filter((row) => row.issue.issue === filter) : stageRows;
  return (
    <section className="panel flex flex-none flex-col gap-2 px-5 py-4 max-sm:px-3" aria-labelledby="work-list">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <h2 id="work-list" className="text-[15px] font-semibold">{t("Việc cần làm", "To do")}</h2>
        {stage && (
          <Tabs
            label={t("Nhóm việc cần làm", "To-do stage")}
            value={stage}
            onChange={(key) => { setPicked(key); setKind(""); setAll(false); }}
            items={tabs.map(([key, name]) => [key, name, stages[key].length])}
          />
        )}
        {types.size > 0 && (
          <select
            aria-label={t("Loại việc", "Issue type")}
            className="input ml-auto !w-auto max-w-full"
            value={filter}
            onChange={(event) => { setKind(event.target.value); setAll(false); }}
          >
            <option value="">{t("Tất cả loại", "All types")} ({number(stageRows.length)})</option>
            {[...types].map(([key, type]) => (
              <option key={key} value={key}>{type.label} ({number(type.count)})</option>
            ))}
          </select>
        )}
      </div>
      {!stage ? (
        <div className="flex items-center gap-3 py-2">
          <Icon name="check" size={20} className="flex-none text-ok" />
          <div>
            <b>{t("Không có việc nào cần làm", "Nothing to do")}</b>
            <p className="text-muted">
              {t("Dữ liệu đã khai báo không có mục nào quá hạn hay sắp đến hạn.", "Nothing in the recorded data is overdue or due soon.")}
            </p>
          </div>
        </div>
      ) : (
        <div>
          <ul className={`work-list ${all ? "scroll-hover max-h-[440px] overflow-y-auto" : ""}`}>
            {(all ? rows : rows.slice(0, SHORT)).map((row) => <li key={row.key}><Row row={row} stage={stage} /></li>)}
          </ul>
          {rows.length > SHORT && (
            <button type="button" className="link mt-2 px-2.5 text-[12.5px]" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("Thu gọn", "Show fewer") : t(`Xem tất cả ${number(rows.length)}`, `Show all ${number(rows.length)}`)}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Row({ row, stage }: { row: WorkRow; stage: WorkStage }) {
  const { issue, project, owner, note, days, what, to } = row;
  const who = [project, owner].filter(Boolean).join(" · ");
  const tone = stage === "overdue" ? "font-medium text-error" : stage === "soon" && days! <= CLOSE_DAYS ? "font-medium text-warn" : "text-muted";
  const body = (
    <>
      <span className="work-row__name truncate font-medium" title={issue.name}>{issue.name}</span>
      <span className="work-row__what truncate" title={what}>{what}</span>
      {/* An inactive contact is already named as the owner. */}
      <span className={`work-row__when truncate tabular-nums ${tone}`} title={note}>{note === owner ? "" : note}</span>
      <span className="work-row__who truncate text-muted" title={who}>{who}</span>
    </>
  );
  return to
    ? <Link to={to} className="work-row text-inherit no-underline hover:bg-hover">{body}</Link>
    : <div className="work-row">{body}</div>;
}

/** Stands in for the whole page, so nothing below the list moves once it is filled. */
export function WorkListSkeleton() {
  const t = useT();
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{t("Đang tải…", "Loading…")}</span>
      {[5, 1, 8].map((rows, index) => (
        <div key={index} aria-hidden="true" className="panel flex flex-col gap-4 px-5 py-4">
          {Array.from({ length: rows }, (_, row) => <span key={row} className="skeleton" style={{ width: `${88 - ((row * 17) % 40)}%` }} />)}
        </div>
      ))}
    </div>
  );
}

import { useState } from "react";
import { Link } from "react-router";
import { number } from "../lib/format";
import { useT } from "../lib/i18n";
import type { WorkGroup, WorkItem } from "../lib/worklist";
import { Icon, type IconName } from "./Icon";
import { Status } from "./ui";

/** How many items a group shows before "show all". */
const SHORT = 3;

const ICONS: Record<string, IconName> = { server: "server", vulnerability: "shield", domain: "key", asset: "package" };

/** What needs doing, most urgent first. */
export function WorkList({ groups }: { groups: WorkGroup[] }) {
  const t = useT();
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <section className="panel flex flex-none flex-col gap-3 px-5 py-4 max-sm:px-3" aria-labelledby="work-list">
      <h2 id="work-list" className="flex items-center gap-2 text-[15px] font-semibold">
        {t("Việc cần làm", "To do")}
        {total > 0 && <span className="proj-count-pill">{number(total)}</span>}
      </h2>
      {total === 0 ? (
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
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(380px,100%),1fr))] items-start gap-x-6 gap-y-4">
          {groups.map((group) => <Group key={group.key} group={group} />)}
        </div>
      )}
    </section>
  );
}

function Group({ group }: { group: WorkGroup }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const { items } = group;
  return (
    <section className="min-w-0" aria-label={group.label}>
      <h3 className="flex items-center gap-2 border-b border-border pb-1.5 text-[13px] font-semibold">
        <Status tone={group.tone}>{group.label}</Status>
        <span className="proj-count-pill">{number(items.length)}</span>
      </h3>
      <ul className={`m-0 list-none p-0 ${all ? "scroll-hover max-h-[440px] overflow-y-auto" : ""}`}>
        {(all ? items : items.slice(0, SHORT)).map((item) => (
          <li key={item.key}><Item item={item} entity={group.entity} /></li>
        ))}
      </ul>
      {items.length > SHORT && (
        <button type="button" className="link mt-1 px-2.5 text-[12.5px]" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Thu gọn", "Show fewer") : t(`Xem tất cả ${number(items.length)}`, `Show all ${number(items.length)}`)}
        </button>
      )}
    </section>
  );
}

function Item({ item, entity }: { item: WorkItem; entity: string }) {
  const t = useT();
  const { issue, project, owner, note, days } = item;
  const body = (
    <>
      <Icon name={ICONS[entity] ?? "warning"} size={14} className="mt-0.5 flex-none text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={issue.name}>{issue.name}</span>
        <span className="block truncate text-[12px] text-muted">
          {[project, owner || t("chưa có người phụ trách", "no owner")].filter(Boolean).join(" · ")}
        </span>
      </span>
      {note && (
        <span
          title={note}
          className={`max-w-[45%] flex-none truncate text-right text-[12px] tabular-nums ${days !== null && days < 0 ? "font-semibold text-text" : "text-muted"}`}
        >
          {note}
        </span>
      )}
    </>
  );
  return item.to
    ? <Link to={item.to} className="list-item !items-start text-inherit no-underline">{body}</Link>
    : <div className="list-item !cursor-default !items-start">{body}</div>;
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

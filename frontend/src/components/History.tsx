import type { AuditEntry } from "../api/types";
import { describe } from "../lib/changes";
import { dateTime, dateTimeFull } from "../lib/format";
import { useI18n } from "../lib/i18n";

export function History({ entries }: { entries: AuditEntry[] }) {
  const { lang, t } = useI18n();
  if (!entries.length) return <p className="py-2 text-muted">{t("Chưa có thay đổi nào.", "No changes yet.")}</p>;
  return (
    <div className="timeline">
      {entries.map((entry) => [
        <time key={`${entry.id}t`} className="mono whitespace-nowrap text-[12px] text-muted tabular-nums" dateTime={entry.at} title={dateTimeFull(entry.at)}>
          {dateTime(entry.at)}
        </time>,
        <span key={entry.id}>
          <b>{entry.actor_email === "system" ? t("Hệ thống", "System") : entry.actor_email.split("@")[0]}</b> {describe(entry, lang)}
        </span>,
      ])}
    </div>
  );
}

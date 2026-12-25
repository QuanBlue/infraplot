import type { AuditEntry } from "../api/types";
import { describe } from "../lib/changes";
import { ago, dateTime } from "../lib/format";

export function History({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <p className="py-2 text-muted">Chưa có thay đổi nào.</p>;
  return (
    <div className="timeline list-in">
      {entries.map((entry) => [
        <time key={`${entry.id}t`} className="text-muted" dateTime={entry.at} title={dateTime(entry.at)}>
          {ago(entry.at)}
        </time>,
        <span key={entry.id}>
          <b>{entry.actor_email === "system" ? "Hệ thống" : entry.actor_email.split("@")[0]}</b> {describe(entry)}
        </span>,
      ])}
    </div>
  );
}

import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useServers } from "../api/queries";
import type { AuditEntry } from "../api/types";
import { auditFieldLabel, describe } from "../lib/changes";
import { dateTimeFull, matches } from "../lib/format";
import { type Lang, useI18n } from "../lib/i18n";
import { actionLabels, entityLabels } from "../lib/labels";
import { useMe } from "../me";
import { Icon } from "./Icon";
import { Button, Dropdown, Empty } from "./ui";

const IGNORED_DIFF_KEYS = new Set(["version", "updated_at", "created_at", "id", "reviewed_at"]);

type Values = Record<string, unknown>;
const isValues = (value: unknown): value is Values => typeof value === "object" && value !== null && !Array.isArray(value);

export type ActionTone = "create" | "update" | "delete" | "auth" | "neutral";

export function actionTone(action: string): ActionTone {
  const a = action.toLowerCase();
  if (a === "create" || a === "attach" || a === "import" || a === "enable_two_factor" || a === "handover" || a === "restore" || a === "approve") return "create";
  if (a === "delete" || a === "purge" || a === "detach" || a === "revoke" || a === "lock" || a === "disable_two_factor" || a === "reject") return "delete";
  if (a === "login" || a === "logout" || a === "change_password" || a === "reset_password" || a === "reset_two_factor" || a === "rotate_key") {
    return "auth";
  }
  if (a === "update" || a === "transition" || a === "review" || a === "bulk" || a === "reopen" || a === "return" || a === "check") return "update";
  return "neutral";
}

const TONE_BADGE: Record<ActionTone, string> = {
  create: "border-ok/25 bg-ok/10 text-ok",
  update: "border-accent/25 bg-accent-soft text-accent",
  delete: "border-error/25 bg-error/10 text-error",
  auth: "border-warn/30 bg-warn/10 text-warn",
  neutral: "border-border bg-subtle text-muted",
};

const TONE_DOT: Record<ActionTone, string> = {
  create: "bg-ok",
  update: "bg-accent",
  delete: "bg-error",
  auth: "bg-warn",
  neutral: "bg-border-strong",
};

export function ActionBadge({ action, lang }: { action: string; lang: Lang }) {
  const label = actionLabels(lang)[action] ?? action.replaceAll("_", " ");
  const text = label.charAt(0).toUpperCase() + label.slice(1);
  const tone = actionTone(action);
  return (
    <span className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[11px] font-semibold leading-tight whitespace-nowrap ${TONE_BADGE[tone]}`}>
      {text}
    </span>
  );
}

export function ActorAvatar({ email, name }: { email?: string; name?: string }) {
  const isSystem = email === "system" || name === "system";
  if (isSystem) {
    return (
      <span className="inline-flex h-5 w-5 flex-none items-center justify-center rounded-full border border-border bg-subtle text-muted" aria-hidden="true">
        <Icon name="gear" size={11} />
      </span>
    );
  }
  const raw = (name || email?.split("@")[0] || "?").trim();
  const initials = raw
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("") || "?";
  return (
    <span
      className="inline-flex h-5 w-5 flex-none items-center justify-center rounded-full border border-border bg-subtle text-[11px] font-semibold text-text"
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}

export interface DiffChange {
  field: string;
  before: string;
  after: string;
}

function formatVal(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value.length > 48 ? `${value.slice(0, 48)}…` : value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const joined = value.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ");
    return joined ? (joined.length > 48 ? `${joined.slice(0, 48)}…` : joined) : "—";
  }
  const s = JSON.stringify(value);
  return s.length > 48 ? `${s.slice(0, 48)}…` : s;
}

export function extractAuditMeta(entry: AuditEntry): {
  targetName: string | null;
  targetHref: string | null;
  diffs: DiffChange[];
  summaryPills: [string, string][];
} {
  const detail = isValues(entry.detail) ? entry.detail : {};
  const before = isValues(detail.before) ? detail.before : null;
  const after = isValues(detail.after) ? detail.after : null;
  const now = after ?? detail;
  const inner = isValues(now.server) ? now.server : now;
  const targetName =
    ([inner.name, inner.tag, inner.code, inner.title, inner.email, inner.address, inner.cidr, inner.label, detail.file].find(
      (value) => typeof value === "string" && value.trim().length > 0,
    ) as string | undefined) ?? null;

  const isDeleted = entry.action === "delete";
  let targetHref: string | null = null;
  if (!isDeleted && entry.entity_id) {
    if (entry.entity === "server") targetHref = `/servers/${entry.entity_id}`;
    else if (entry.entity === "project") targetHref = `/projects/${entry.entity_id}`;
    else if (entry.entity === "vulnerability") targetHref = `/vulnerabilities/${entry.entity_id}`;
    else if (entry.entity === "asset") targetHref = `/assets/${entry.entity_id}`;
  }

  const diffs: DiffChange[] = [];
  if (before && after) {
    for (const key of Object.keys(after)) {
      if (IGNORED_DIFF_KEYS.has(key)) continue;
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
        diffs.push({ field: key, before: formatVal(before[key]), after: formatVal(after[key]) });
      }
    }
  }

  const summaryPills: [string, string][] = [];
  if (!diffs.length) {
    if (typeof detail.from === "string" && typeof detail.to === "string") {
      summaryPills.push(["status", `${detail.from} → ${detail.to}`]);
    }
    if (typeof detail.file === "string" && detail.file) {
      summaryPills.push(["file", detail.file]);
    }
    if (typeof detail.count === "number") {
      summaryPills.push(["count", String(detail.count)]);
    }
  }

  return { targetName, targetHref, diffs, summaryPills };
}

export function AuditDiffPills({ diffs, summaryPills }: { diffs: DiffChange[]; summaryPills: [string, string][] }) {
  const { lang, t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (!diffs.length && !summaryPills.length) return null;
  const shown = expanded ? diffs : diffs.slice(0, 4);
  const hiddenCount = diffs.length - shown.length;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {shown.map((d) => (
        <span
          key={d.field}
          className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-subtle px-1.5 py-0.5 text-[11.5px] leading-tight"
          title={`${auditFieldLabel(d.field, lang)}: ${d.before} → ${d.after}`}
        >
          <span className="font-medium text-muted">{auditFieldLabel(d.field, lang)}</span>
          <span className="mono truncate text-muted line-through opacity-75">{d.before}</span>
          <span className="text-muted">→</span>
          <span className="mono truncate font-medium text-text">{d.after}</span>
        </span>
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="cursor-pointer rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted hover:border-border-strong hover:text-text"
        >
          +{hiddenCount} {t("thay đổi nữa", "more")}
        </button>
      )}
      {expanded && diffs.length > 4 && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="cursor-pointer border-0 bg-transparent px-1 text-[11px] text-muted hover:text-text"
        >
          {t("Thu gọn", "Less")}
        </button>
      )}
      {summaryPills.map(([k, v]) => (
        <span key={k} className="inline-flex items-center gap-1 rounded border border-border bg-subtle px-1.5 py-0.5 text-[11.5px] leading-tight">
          <span className="text-muted">{k}:</span>
          <span className="mono font-medium text-text">{v}</span>
        </span>
      ))}
    </div>
  );
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function clockOnly(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatDayHeading(iso: string, lang: Lang): string {
  const d = new Date(iso);
  const now = new Date();
  const today = dayKey(now.toISOString());
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = dayKey(yest.toISOString());
  const key = dayKey(iso);
  const formatted = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
  if (key === today) return lang === "en" ? `Today · ${formatted}` : `Hôm nay · ${formatted}`;
  if (key === yesterday) return lang === "en" ? `Yesterday · ${formatted}` : `Hôm qua · ${formatted}`;
  return formatted;
}

export function History({ entries: history }: { entries: AuditEntry[] }) {
  const { lang, t } = useI18n();
  const { canViewSecrets } = useMe();
  const servers = useServers().data;
  const projects = useMemo(() => new Map(servers?.map((server) => [server.id, server.project_id])), [servers]);
  // After a move, access requires the current project role and the snapshot's project role.
  const entries = history.map((entry) => {
    if (entry.entity !== "server") return entry;
    const projectId = projects.get(entry.entity_id);
    const { before, after } = entry.detail;
    const visible = (snapshot: unknown) => {
      if (!isValues(snapshot) || !("access" in snapshot)) return snapshot;
      const snapshotId = typeof snapshot.project_id === "string" ? snapshot.project_id : projectId;
      if (canViewSecrets(projectId) && canViewSecrets(snapshotId)) return snapshot;
      const copy = { ...snapshot };
      delete copy.access;
      return copy;
    };
    return { ...entry, detail: { ...entry.detail, before: visible(before), after: visible(after) } };
  });
  const [query, setQuery] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [entityFilter, setEntityFilter] = useState("");

  const entities = entityLabels(lang);
  const actions = actionLabels(lang);

  const entityOptions = useMemo(() => {
    const keys = [...new Set(entries.map((e) => e.entity))];
    return keys.map((k) => ({ value: k, label: (entities[k] ?? k).replace(/^./, (c) => c.toUpperCase()) }));
  }, [entries, entities]);

  const actionOptions = useMemo(() => {
    const keys = [...new Set(entries.map((e) => e.action))];
    return keys.map((k) => ({ value: k, label: (actions[k] ?? k).replace(/^./, (c) => c.toUpperCase()) }));
  }, [entries, actions]);

  const filtered = useMemo(() => {
    return entries.filter((entry) => {
      if (actionFilter && entry.action !== actionFilter) return false;
      if (entityFilter && entry.entity !== entityFilter) return false;
      if (query.trim()) {
        const entityName = entities[entry.entity] ?? entry.entity;
        if (!matches(query, entry.actor_email, entry.actor_name, entry.actor_account, entityName, describe(entry, lang))) return false;
      }
      return true;
    });
  }, [entries, actionFilter, entityFilter, query, entities, lang]);

  const groupedByDay = useMemo(() => {
    const groups: { key: string; label: string; items: AuditEntry[] }[] = [];
    for (const entry of filtered) {
      const k = dayKey(entry.at);
      const last = groups[groups.length - 1];
      if (last && last.key === k) last.items.push(entry);
      else groups.push({ key: k, label: formatDayHeading(entry.at, lang), items: [entry] });
    }
    return groups;
  }, [filtered, lang]);

  if (!entries.length) {
    return <p className="py-4 text-center text-muted">{t("Chưa có thay đổi nào.", "No changes yet.")}</p>;
  }

  const showControls = entries.length > 5;
  const hasFilter = !!(query.trim() || actionFilter || entityFilter);

  return (
    <div className="flex flex-col gap-3.5">
      {showControls && (
        <div className="cluster flex-wrap">
          <input
            type="search"
            className="input !w-[230px]"
            placeholder={t("Lọc người thực hiện, đối tượng…", "Filter by actor, target, details…")}
            aria-label={t("Lọc lịch sử", "Filter history")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {actionOptions.length > 1 && (
            <div className="w-[152px]">
              <Dropdown
                aria-label={t("Hành động", "Action")}
                value={actionFilter}
                options={[{ value: "", label: t("Mọi hành động", "All actions") }, ...actionOptions]}
                onChange={setActionFilter}
              />
            </div>
          )}
          {entityOptions.length > 1 && (
            <div className="w-[152px]">
              <Dropdown
                aria-label={t("Đối tượng", "Entity")}
                value={entityFilter}
                options={[{ value: "", label: t("Mọi đối tượng", "All entities") }, ...entityOptions]}
                onChange={setEntityFilter}
              />
            </div>
          )}
          {hasFilter && (
            <Button small variant="quiet" onClick={() => (setQuery(""), setActionFilter(""), setEntityFilter(""))}>
              {t("Xóa lọc", "Clear")}
            </Button>
          )}
          <span className="ml-auto text-[12px] text-muted tabular-nums">
            {t(`${filtered.length} sự kiện`, `${filtered.length} ${filtered.length === 1 ? "event" : "events"}`)}
          </span>
        </div>
      )}

      {!filtered.length ? (
        <Empty title={t("Không có sự kiện nào khớp", "No matching events")}>
          <Button onClick={() => (setQuery(""), setActionFilter(""), setEntityFilter(""))}>{t("Xóa bộ lọc", "Clear filters")}</Button>
        </Empty>
      ) : (
        <div className="flex flex-col gap-5">
          {groupedByDay.map((group) => (
            <section key={group.key} className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[11.5px] font-semibold text-muted">{group.label}</span>
                <span className="text-[11px] text-muted tabular-nums">({group.items.length})</span>
              </div>
              <ol className="relative ml-2 flex flex-col border-l border-border/70 pl-4">
                {group.items.map((entry) => {
                  const actor = entry.actor_email === "system" ? t("Hệ thống", "System") : entry.actor_account || entry.actor_email.split("@")[0];
                  const actionText = actionLabels(lang)[entry.action] ?? entry.action.replaceAll("_", " ");
                  const entityName = entities[entry.entity] ?? entry.entity;
                  const tone = actionTone(entry.action);
                  const { targetName, targetHref, diffs, summaryPills } = extractAuditMeta(entry);
                  const selfAction =
                    ["login", "change_password", "export", "rotate_key"].includes(entry.action) ||
                    (entry.action.endsWith("_two_factor") && entry.action !== "reset_two_factor");
                  return (
                    <li
                      key={entry.id}
                      className="relative rounded-md px-2 py-1.5 transition-colors hover:bg-subtle/70"
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute top-3 -left-[20px] h-1.5 w-1.5 rounded-full ring-2 ring-surface ${TONE_DOT[tone]}`}
                      />
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[13px] leading-5">
                        <span className="font-medium text-text" title={entry.actor_name || entry.actor_email}>
                          {actor}
                        </span>
                        <span className="text-muted">
                          {selfAction ? actionText : `${actionText} ${entityName}`}
                        </span>
                        {targetName ? (
                          targetHref ? (
                            <Link to={targetHref} className="font-medium text-text hover:text-accent hover:underline">
                              {targetName}
                            </Link>
                          ) : (
                            <span className="font-medium text-text">{targetName}</span>
                          )
                        ) : !selfAction ? (
                          <span className="text-muted">{describe(entry, lang)}</span>
                        ) : null}
                        <time
                          className="mono ml-auto whitespace-nowrap text-[11.5px] text-muted tabular-nums"
                          dateTime={entry.at}
                          title={dateTimeFull(entry.at)}
                        >
                          {clockOnly(entry.at)}
                        </time>
                      </div>
                      <AuditDiffPills diffs={diffs} summaryPills={summaryPills} />
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

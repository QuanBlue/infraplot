/** Turns the flat issue list into groups of things to do, most urgent first. */
import type { Issue } from "../api/queries";
import type { ProjectRow, ServerRow } from "../api/types";
import type { useMe } from "../me";
import { type Lang } from "./i18n";
import { issueLabels, type Tone } from "./labels";

export interface WorkItem {
  key: string;
  issue: Issue;
  project: string;
  owner: string;
  ownerName: string;
  /** Days until the deadline, negative when it has passed, null when there is no date. */
  days: number | null;
  note: string;
  to: string | null;
}

export interface WorkGroup {
  key: string;
  label: string;
  entity: string;
  tone: Tone;
  items: WorkItem[];
}

type Access = Pick<ReturnType<typeof useMe>, "canEditServers" | "canManageProject">;

const EXPIRED = ":expired";
const EXPIRY = ["domain_expiring", "cert_expiring"];
/** Kinds missing here still show, before the housekeeping ones if they have a date and last if not. */
const ORDER = [
  ...EXPIRY.map((kind) => kind + EXPIRED),
  "vuln_overdue",
  ...EXPIRY,
  "vuln_due_soon",
  "vuln_risk_expiring",
  "vuln_pending_retest",
  "dated",
  "not_reviewed",
  "retired_with_ip",
  "inactive_contact",
  "no_ports",
  "warranty_ending",
  "undated",
];

/** Whole calendar days from today, so a plain date never shifts with the time zone. */
export function daysUntil(value: string, now = new Date()): number | null {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const at = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : new Date(value);
  if (!value || Number.isNaN(at.getTime())) return null;
  const day = (time: Date) => Date.UTC(time.getFullYear(), time.getMonth(), time.getDate()) / 86_400_000;
  return day(at) - day(now);
}

function timing(kind: string, days: number, lang: Lang) {
  const vi = lang === "vi";
  const n = Math.abs(days);
  const unit = vi ? "ngày" : n === 1 ? "day" : "days";
  if (kind === "vuln_pending_retest") return vi ? `Đã chờ ${n} ${unit}` : `Waiting ${n} ${unit}`;
  if (days === 0) return vi ? "Đến hạn hôm nay" : "Due today";
  if (days > 0) return vi ? `Còn ${n} ${unit}` : `${n} ${unit} left`;
  if (/expir|warranty/.test(kind)) return vi ? `Hết hạn ${n} ${unit} trước` : `Expired ${n} ${unit} ago`;
  return vi ? `Trễ ${n} ${unit}` : `${n} ${unit} late`;
}

/** The page where this can be fixed, or at least seen by people who cannot edit it. */
export function issueLink(issue: Issue, { canEditServers, canManageProject }: Access): string | null {
  const project = issue.project_id ?? undefined;
  switch (issue.entity) {
    case "server":
      if (issue.issue === "no_ports" && canEditServers(project)) return `/servers/${issue.id}/edit?section=network`;
      // A server takes its owner and BO from the project.
      if (issue.issue === "inactive_contact" && project && canManageProject(project)) return `/projects/${project}?tab=settings`;
      return `/servers/${issue.id}`;
    case "vulnerability":
      return `/vulnerabilities/${issue.id}`;
    case "asset":
      return `/assets/${issue.id}`;
    case "domain":
      return project ? `/projects/${project}?domain=${issue.id}` : `/domains?open=${issue.id}`;
    default:
      return project ? `/projects/${project}` : null;
  }
}

export function workGroups(
  issues: Issue[],
  { servers, projects, access, lang, now = new Date() }: { servers: ServerRow[]; projects: ProjectRow[]; access: Access; lang: Lang; now?: Date },
): WorkGroup[] {
  const labels = issueLabels(lang);
  const serverById = new Map(servers.map((server) => [server.id, server]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const groups = new Map<string, WorkGroup>();
  const ranks = new Map<string, number>();
  for (const issue of issues) {
    const kind = issue.issue;
    const project = projectById.get(issue.project_id ?? "");
    // The issue carries the last review, but what matters is when the next one was due.
    const deadline = kind === "domain_down" ? null : kind === "not_reviewed" ? serverById.get(issue.id)?.review_due : issue.detail;
    const days = deadline ? daysUntil(deadline, now) : null;
    const expired = EXPIRY.includes(kind) && days !== null && days < 0;
    const key = expired ? kind + EXPIRED : kind;
    let group = groups.get(key);
    if (!group) {
      const words = kind.replaceAll("_", " ");
      let label = labels[kind] ?? words.charAt(0).toUpperCase() + words.slice(1);
      if (expired) label = label.replace("sắp hết hạn", "đã hết hạn").replace(/expiring( soon)?/i, "expired");
      if (kind === "cert_expiring") {
        label = expired ? (lang === "vi" ? "Cert hết hạn" : "Cert expired") : (lang === "vi" ? "Cert sắp hết hạn" : "Cert expiring");
      }
      const known = ORDER.indexOf(key);
      ranks.set(key, known >= 0 ? known : ORDER.indexOf(days === null ? "undated" : "dated"));
      group = {
        key,
        label,
        entity: issue.entity,
        tone: expired || kind === "vuln_overdue" ? "error" : "warn",
        items: [],
      };
      groups.set(key, group);
    }
    const server = serverById.get(issue.id);
    const ownerName = (issue.entity === "domain" ? project?.owner : issue.owner) ?? "";
    const ownerAccount = issue.entity === "domain" ? project?.owner_account : issue.entity === "server" && server?.owner === ownerName ? server.owner_account : undefined;
    group.items.push({
      key: `${issue.entity}:${issue.id}:${kind}`,
      issue,
      project: project?.name ?? issue.project ?? "",
      // For domains the issue names the provider, who is not the person to ask.
      owner: ownerAccount || ownerName,
      ownerName,
      days,
      note: days === null ? (kind === "not_reviewed" ? "" : issue.detail) : timing(kind, days, lang),
      to: issueLink(issue, access),
    });
  }
  return [...groups.values()]
    .sort((a, b) => ranks.get(a.key)! - ranks.get(b.key)! || a.label.localeCompare(b.label, lang))
    .map((group) => ({
      ...group,
      items: group.items.sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || a.issue.name.localeCompare(b.issue.name, lang)),
    }));
}

export type WorkStage = "down" | "overdue" | "soon" | "update";
export interface WorkRow extends WorkItem {
  /** What is wrong, in words. */
  what: string;
}

/** One list per stage: past its date, due soon, and records that only need an update. */
export function workStages(groups: WorkGroup[]): Record<WorkStage, WorkRow[]> {
  const stages: Record<WorkStage, WorkRow[]> = { down: [], overdue: [], soon: [], update: [] };
  for (const group of groups) {
    for (const item of group.items) {
      const { days, issue: { issue: kind } } = item;
      // A retest counts how long it has waited, which is not a missed deadline.
      const stage = kind === "domain_down" ? "down" : kind === "vuln_pending_retest" ? "update"
        : group.tone === "error" || kind === "not_reviewed" || (days !== null && days < 0) ? "overdue"
          : days === null ? "update" : "soon";
      stages[stage].push({ ...item, what: item.issue.reason ?? group.label });
    }
  }
  stages.soon.sort((a, b) => a.days! - b.days!);
  return stages;
}

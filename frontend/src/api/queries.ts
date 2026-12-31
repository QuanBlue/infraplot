import { dateTime } from "../lib/format";
import { health, useReason } from "../lib/monitor";
import { useT } from "../lib/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useKept } from "../components/undoDelete";
import { useMe } from "../me";
import { api } from "./client";
import type {
  AccountRow,
  ApiToken,
  AssetRow,
  BackupStatus,
  CatalogItem,
  CatalogKind,
  Contact,
  DomainRow,
  FirewallRow,
  Group,
  InternetLink,
  IpRow,
  Network,
  Person,
  Prefix,
  Profile,
  ProjectRow,
  ReportTemplate,
  ServerRow,
  ServerServiceRow,
  TrashedProjectRow,
  VulnerabilityDetail,
  VulnerabilityQuery,
  VulnerabilityRow,
  VulnerabilitySlaSettings,
} from "./types";

/** A record from a simple list, with what is needed to change it. */
export type Saved<T> = T & { id: string; version: number };

export interface Issue {
  issue: string;
  entity: string;
  id: string;
  name: string;
  project_id: string | null;
  project: string | null;
  owner: string | null;
  detail: string;
  reason?: string;
  stopped?: boolean;
  since?: string | null;
}

const useList = <T>(path: string, options: { enabled?: boolean; refetchInterval?: number | false; retry?: false } = {}) =>
  useKept(useQuery({ queryKey: [path], queryFn: () => api<T[]>("GET", `/${path}`), staleTime: 15_000, ...options }));

export const useServers = () => useList<ServerRow>("servers");
export const useServerServices = (enabled = true) => useList<ServerServiceRow>("server-services", { enabled });
export const useProjects = () => useList<ProjectRow>("projects");
export const useTrashedProjects = (enabled = true) => useList<TrashedProjectRow>("projects/trash", { enabled });
// Reports must preview the same unfiltered rows as the server export.
export const useReportIssues = () => useIssueList();

// All observers of either key share the fetch, including the shell and the Overview card.
const useIssueList = (refresh = false) =>
  useList<Issue>("issues", { refetchInterval: refresh ? 60_000 : false, retry: false });
const DOMAIN_ATTENTION_ONLY = true;

export function attentionIssues(issues: Issue[], domains: DomainRow[] | undefined, scope = "") {
  const byId = new Map(domains?.map((item) => [item.id, item]));
  const certificates = new Map<string, Issue>();
  const result: Issue[] = [];
  for (const item of issues) {
    if (scope && item.project_id !== scope) continue;
    if (item.entity !== "domain") {
      if (!DOMAIN_ATTENTION_ONLY) result.push(item);
      continue;
    }
    const domain = byId.get(item.id);
    // The issues view calls standalone SSL expiry domain_expiring too.
    // The explicit TLS issue needs no metadata. Registration expiry is ambiguous without the kind.
    if ((domain?.kind === "ssl" && item.issue === "domain_expiring") ||
        ((!domains || domain?.kind === "domain") && item.issue === "cert_expiring")) {
      certificates.set(item.id, { ...item, issue: "cert_expiring" });
    }
  }
  return [...result, ...certificates.values()];
}

export function useIssueSources(refresh = false, scope = "") {
  const issues = useIssueList(refresh);
  const domains = useDomains(refresh);
  const reason = useReason();
  const t = useT();
  const domainRows = domains.error ? undefined : domains.data;
  const certificateIssues = issues.error || !issues.data ? [] : attentionIssues(issues.data, domainRows, scope);
  const outages: Issue[] = [];
  for (const domain of domainRows ?? []) {
    if (scope && domain.project_id !== scope) continue;
    if (health({ enabled: domain.monitoring, paused: domain.paused, healthy: domain.healthy }) !== "down") continue;
    const since = dateTime(domain.failing_since);
    outages.push({
      entity: "domain", issue: "domain_down", id: domain.id, name: domain.name,
      project_id: domain.project_id, project: domain.project_name ?? domain.project, owner: null,
      reason: domain.failure_reason == null ? t("Đang lỗi", "Down") : reason(domain.failure_reason, domain.failure_status),
      stopped: domain.failure_reason === 15, since: domain.failing_since,
      detail: domain.failing_since ? t(`Từ ${since}`, `Since ${since}`) : "",
    });
  }
  return { issues, domains, data: [...outages, ...certificateIssues] };
}

// The shell and project summary show complete totals only.
export function useIssues(refresh = false, scope = "") {
  const { issues, domains, data } = useIssueSources(refresh, scope);
  const error = issues.error ?? domains.error;
  return {
    data: issues.data && domains.data && !error ? data : undefined,
    error,
    isPending: !error && (issues.isPending || domains.isPending),
  };
}
export const useContacts = () => useList<Saved<Contact>>("contacts");
export function useDirectory(projectId?: string) {
  const { can, hasProjectOwner } = useMe();
  const full = can("projects.edit") || hasProjectOwner;
  return useList<Person>(full ? "directory" : `projects/${projectId}/members`, { enabled: full || !!projectId });
}
export const useAccounts = () => useList<AccountRow>("users");
export const useGroups = () => useList<Saved<Group> & { user_ids: string[] }>("groups");
export const useTokens = () => useList<ApiToken>("tokens");
export const useTemplates = () => useList<Saved<ReportTemplate>>("report-templates");
export const useAssets = () => useList<AssetRow>("assets", { enabled: useMe().can("assets.view") });
export const useNetworks = () => useList<Saved<Network>>("networks", { enabled: useMe().canViewIpam() });
export const usePrefixes = () => useList<Saved<Prefix> & { used: number }>("prefixes", { enabled: useMe().canViewIpam() });
export const useIps = () => useList<IpRow>("ips", { enabled: useMe().can("networks.view") });
export const useInternetLinks = () => useList<Saved<InternetLink>>("internet-links", { enabled: useMe().canViewIpam() });
export const useDomains = (refresh = false) => useList<DomainRow>("domains", { refetchInterval: refresh ? 60_000 : false, retry: false });
export const useFirewall = () => useList<FirewallRow>("firewall");

export function vulnerabilityListOptions(params?: VulnerabilityQuery) {
  return {
    queryKey: ["vulnerabilities", params ?? {}],
    queryFn: () => {
      const search = new URLSearchParams();
      for (const key of ["project_id", "severity", "status", "mine", "overdue", "assessment", "source", "q"] as const) {
        const value = params?.[key];
        if (value != null && value !== "") search.set(key, String(value));
      }
      return api<VulnerabilityRow[]>("GET", search.size ? `/vulnerabilities?${search}` : "/vulnerabilities");
    },
    staleTime: 15_000,
  };
}

export function useVulnerabilities(params?: VulnerabilityQuery) {
  return useKept(useQuery(vulnerabilityListOptions(params)));
}

export function useVulnerability(id: string | undefined) {
  return useKept(useQuery({
    queryKey: ["vulnerability", id],
    queryFn: () => api<VulnerabilityDetail>("GET", `/vulnerabilities/${id}`),
    enabled: !!id,
  }));
}

export const useVulnerabilitySla = () =>
  useQuery({
    queryKey: ["vulnerability-sla"],
    queryFn: () => api<VulnerabilitySlaSettings>("GET", "/settings/vulnerability-sla"),
    staleTime: 60_000,
  });

export function useCatalog(kind: CatalogKind) {
  const list = useList<Saved<CatalogItem>>("catalog");
  return { ...list, data: list.data?.filter((item) => item.kind === kind) };
}

export const useBackups = () =>
  useQuery({ queryKey: ["backups"], queryFn: () => api<BackupStatus>("GET", "/backups"), refetchInterval: 15_000 });

/** Servers, addresses and issues depend on each other, so a change reloads what is on screen. */
export function useRefresh() {
  const client = useQueryClient();
  return () =>
    client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "me" });
}

export type ProfileTarget = { userId?: string | null; contactId?: string | null; projectId?: string | null };

function useProfile({ userId, contactId, projectId }: ProfileTarget, related: boolean, open: boolean) {
  const { user } = useMe();
  const path = userId ? `user/${userId}` : `contact/${contactId}`;
  const params = new URLSearchParams();
  if (projectId) params.set("project_id", projectId);
  if (related) params.set("include_related", "true");
  return useQuery({
    queryKey: ["profile", user.id, path, projectId, related],
    queryFn: () => api<Profile>("GET", `/profiles/${path}?${params}`),
    enabled: open && !!(userId || contactId),
    staleTime: related ? 0 : 60_000,
    gcTime: related ? 0 : 300_000,
    retry: false,
  });
}

export const useProfileCard = (target: ProfileTarget, open: boolean) => useProfile(target, false, open);
export const useProfileDetail = (target: ProfileTarget) => useProfile(target, true, true);

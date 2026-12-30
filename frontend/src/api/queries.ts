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
}

const useList = <T>(path: string, enabled = true) =>
  useKept(useQuery({ queryKey: [path], queryFn: () => api<T[]>("GET", `/${path}`), enabled, staleTime: 15_000 }));

export const useServers = () => useList<ServerRow>("servers");
export const useServerServices = (enabled = true) => useList<ServerServiceRow>("server-services", enabled);
export const useProjects = () => useList<ProjectRow>("projects");
export const useTrashedProjects = (enabled = true) => useList<TrashedProjectRow>("projects/trash", enabled);
export const useIssues = () => useList<Issue>("issues");
export const useContacts = () => useList<Saved<Contact>>("contacts");
export function useDirectory(projectId?: string) {
  const { can, hasProjectOwner } = useMe();
  const full = can("projects.edit") || hasProjectOwner;
  return useList<Person>(full ? "directory" : `projects/${projectId}/members`, full || !!projectId);
}
export const useAccounts = () => useList<AccountRow>("users");
export const useGroups = () => useList<Saved<Group> & { user_ids: string[] }>("groups");
export const useTokens = () => useList<ApiToken>("tokens");
export const useTemplates = () => useList<Saved<ReportTemplate>>("report-templates");
export const useAssets = () => useList<AssetRow>("assets", useMe().can("assets.view"));
export const useNetworks = () => useList<Saved<Network>>("networks", useMe().canViewIpam());
export const usePrefixes = () => useList<Saved<Prefix> & { used: number }>("prefixes", useMe().canViewIpam());
export const useIps = () => useList<IpRow>("ips", useMe().can("networks.view"));
export const useInternetLinks = () => useList<Saved<InternetLink>>("internet-links", useMe().canViewIpam());
export const useDomains = () => useList<DomainRow>("domains");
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

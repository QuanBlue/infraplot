import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  Prefix,
  ProjectRow,
  ReportTemplate,
  ServerRow,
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
  useQuery({ queryKey: [path], queryFn: () => api<T[]>("GET", `/${path}`), enabled, staleTime: 15_000 });

export const useServers = () => useList<ServerRow>("servers");
export const useProjects = () => useList<ProjectRow>("projects");
export const useIssues = () => useList<Issue>("issues");
export const useContacts = () => useList<Saved<Contact>>("contacts");
export const useAccounts = () => useList<AccountRow>("users");
export const useGroups = () => useList<Saved<Group> & { user_ids: string[] }>("groups");
export const useTokens = () => useList<ApiToken>("tokens");
export const useTemplates = () => useList<Saved<ReportTemplate>>("report-templates");
export const useAssets = () => useList<AssetRow>("assets", useMe().can("assets.view"));
export const useNetworks = () => useList<Saved<Network>>("networks", useMe().can("networks.view"));
export const usePrefixes = () => useList<Saved<Prefix>>("prefixes", useMe().can("networks.view"));
export const useIps = () => useList<IpRow>("ips", useMe().can("networks.view"));
export const useInternetLinks = () => useList<Saved<InternetLink>>("internet-links", useMe().can("networks.view"));
export const useDomains = () => useList<DomainRow>("domains");
export const useFirewall = () => useList<FirewallRow>("firewall");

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

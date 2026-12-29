import { createContext, useContext } from "react";
import type { CatalogKind, Me, Permission } from "./api/types";

export const MeContext = createContext<Me | null>(null);

/** The signed-in user. The server enforces every permission; this only hides buttons. */
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe needs a signed-in user");
  const can = (permission: Permission) => me.permissions.includes(permission);
  const ownerProjects = me.owner_projects;
  const boProjects = me.bo_projects;
  const isProjectOwner = (id?: string) => !!id && ownerProjects.includes(id);
  const isProjectBo = (id?: string) => !!id && boProjects.includes(id);
  const isProjectEditor = (id?: string) => isProjectOwner(id) || isProjectBo(id);
  const hasProjectOwner = ownerProjects.length > 0;
  const hasProjectEditor = hasProjectOwner || boProjects.length > 0;
  const canEditCatalogKind = (kind: CatalogKind) => {
    const infrastructure = can("projects.edit") || can("servers.edit");
    switch (kind) {
      case "source":
      case "server_role":
        return infrastructure;
      case "asset_type":
        return can("assets.edit");
      case "location":
        return infrastructure || can("assets.edit");
    }
  };
  return {
    user: me.user,
    isSuperAdmin: me.user.role === "superadmin",
    isAdmin: me.user.role !== "user",
    ownerProjects,
    boProjects,
    isProjectOwner,
    isProjectBo,
    hasProjectOwner,
    canAssignProjectOwner: me.user.role === "superadmin" || me.user.role === "project_admin",
    canEditCatalogKind,
    isProjectEditor,
    hasProjectEditor,
    can,
    canManageProject: (projectId: string | undefined) => can("projects.edit") || isProjectOwner(projectId),
    canEditServers: (projectId?: string) => (projectId ? can("servers.edit") || isProjectEditor(projectId) : can("servers.edit") || hasProjectEditor),
    canEditMaps: (projectId?: string) => (projectId ? can("maps.edit") || isProjectEditor(projectId) : can("maps.edit") || hasProjectEditor),
    canViewSecrets: (projectId: string | undefined) => can("secrets.view") || can("secrets.edit") || isProjectEditor(projectId),
    canEditSecrets: (projectId: string | undefined) => can("secrets.edit") || isProjectEditor(projectId),
    canViewIpam: () => can("networks.view") || can("servers.edit") || hasProjectEditor,
    canViewVulnerabilities: () => can("vulnerabilities.view") || can("projects.view"),
    canManageVulnerabilities: (projectId?: string) =>
      projectId ? can("vulnerabilities.edit") || isProjectEditor(projectId) : can("vulnerabilities.edit") || hasProjectEditor,
  };
}

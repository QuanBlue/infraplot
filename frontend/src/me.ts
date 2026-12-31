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
  // Credential access is role-based, even if a legacy group grants secrets permissions.
  const isProjectCredentialAdmin = me.user.role === "superadmin" || me.user.role === "project_admin";
  const canAccessSecrets = (projectId: string | undefined) => isProjectCredentialAdmin || isProjectEditor(projectId);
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
    /** The superadmin looking at the app as `user`, if any. */
    viewer: me.viewer,
    isSuperAdmin: me.user.role === "superadmin",
    isAdmin: me.user.role !== "user",
    ownerProjects,
    boProjects,
    isProjectOwner,
    isProjectBo,
    hasProjectOwner,
    canAssignProjectOwner: isProjectCredentialAdmin,
    canAssignProjectBo: (projectId?: string) => isProjectCredentialAdmin || isProjectOwner(projectId),
    canEditCatalogKind,
    isProjectEditor,
    hasProjectEditor,
    can,
    canManageProject: (projectId: string | undefined) => can("projects.edit") || isProjectOwner(projectId),
    canDeleteProject: (projectId?: string) => isProjectCredentialAdmin || isProjectOwner(projectId),
    canPurgeProject: isProjectCredentialAdmin,
    canEditServers: (projectId?: string) => (projectId ? can("servers.edit") || isProjectEditor(projectId) : can("servers.edit") || hasProjectEditor),
    canEditMaps: (projectId?: string) => (projectId ? can("maps.edit") || isProjectEditor(projectId) : can("maps.edit") || hasProjectEditor),
    canViewSecrets: canAccessSecrets,
    canEditSecrets: canAccessSecrets,
    canManageProjectDocs: canAccessSecrets,
    canAccessDomainFiles: (projectId?: string | null) => projectId ? canAccessSecrets(projectId) : isProjectCredentialAdmin,
    canViewAnySecrets: () => isProjectCredentialAdmin || hasProjectEditor,
    canViewIpam: () => can("networks.view") || can("servers.edit") || hasProjectEditor,
    canViewVulnerabilities: () => can("vulnerabilities.view") || can("projects.view"),
    canManageVulnerabilities: (projectId?: string) =>
      projectId ? can("vulnerabilities.edit") || isProjectEditor(projectId) : can("vulnerabilities.edit") || hasProjectEditor,
  };
}

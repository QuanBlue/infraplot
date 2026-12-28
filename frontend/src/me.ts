import { createContext, useContext } from "react";
import type { Me, Permission } from "./api/types";

export const MeContext = createContext<Me | null>(null);

/** The signed-in user. The server enforces every permission; this only hides buttons. */
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe needs a signed-in user");
  const can = (permission: Permission) => me.permissions.includes(permission);
  const adminProjects = me.admin_projects ?? [];
  const isProjectAdmin = (projectId: string | undefined) => !!projectId && adminProjects.includes(projectId);
  const hasProjectAdmin = adminProjects.length > 0;
  return {
    user: me.user,
    isSuperAdmin: me.user.role === "superadmin",
    /** Admin or Super Admin. */
    isAdmin: me.user.role !== "user",
    adminProjects,
    isProjectAdmin,
    hasProjectAdmin,
    can,
    canManageProject: (projectId: string | undefined) => can("projects.edit") || isProjectAdmin(projectId),
    canEditServers: (projectId?: string) => (projectId ? can("servers.edit") || isProjectAdmin(projectId) : can("servers.edit") || hasProjectAdmin),
    canEditMaps: (projectId?: string) => (projectId ? can("maps.edit") || isProjectAdmin(projectId) : can("maps.edit") || hasProjectAdmin),
    canViewSecrets: (projectId: string | undefined) => can("secrets.view") || can("secrets.edit") || isProjectAdmin(projectId),
    canEditSecrets: (projectId: string | undefined) => can("secrets.edit") || isProjectAdmin(projectId),
    canViewIpam: () => can("networks.view") || can("servers.edit") || hasProjectAdmin,
    canViewVulnerabilities: () => can("vulnerabilities.view") || can("projects.view"),
    canManageVulnerabilities: (projectId?: string) =>
      projectId ? can("vulnerabilities.edit") || isProjectAdmin(projectId) : can("vulnerabilities.edit") || hasProjectAdmin,
  };
}

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { Me, Permission, ProjectRole, Role } from "./api/types";
import { MeContext, useMe } from "./me";

const legacyPermissions: Permission[] = ["secrets.view", "secrets.edit", "servers.edit", "projects.edit"];

function credentials(role: Role, projectRole?: ProjectRole, permissions: Permission[] = []) {
  const me: Me = {
    user: {
      id: "viewer", username: "viewer", name: "Viewer", email: "viewer@example.com", role,
      must_change_password: false, two_factor: false, receive_emails: false, avatar_version: 0,
    },
    next_step: null,
    permissions,
    owner_projects: projectRole === "owner" ? ["assigned"] : [],
    // The session combines both BO roles and omits ordinary project memberships.
    bo_projects: projectRole === "infra_bo" || projectRole === "app_bo" ? ["assigned"] : [],
  };
  let result!: ReturnType<typeof useMe>;
  function Probe() {
    result = useMe();
    return null;
  }
  renderToStaticMarkup(<MeContext value={me}><Probe /></MeContext>);
  return result;
}

function checkProject(me: ReturnType<typeof useMe>, projectId: string | undefined, allowed: boolean) {
  expect(me.canViewSecrets(projectId)).toBe(allowed);
  expect(me.canEditSecrets(projectId)).toBe(allowed);
  expect(me.canAccessDomainFiles(projectId)).toBe(allowed);
}

describe("project credential access", () => {
  test.each(["superadmin", "project_admin"] as const)("%s has global access without permission flags", (role) => {
    const me = credentials(role);
    checkProject(me, "unassigned", true);
    checkProject(me, undefined, true);
    expect(me.canAccessDomainFiles(null)).toBe(true);
    expect(me.canViewAnySecrets()).toBe(true);
  });

  describe.each(["office_admin", "user"] as const)("%s", (role) => {
    test.each(["owner", "infra_bo", "app_bo"] as const)("%s only has access in their project", (projectRole) => {
      checkProject(credentials(role, projectRole), "assigned", true);
      const me = credentials(role, projectRole, legacyPermissions);
      checkProject(me, "assigned", true);
      checkProject(me, "another", false);
      checkProject(me, undefined, false);
      expect(me.canAccessDomainFiles(null)).toBe(false);
      expect(me.canViewAnySecrets()).toBe(true);
    });

    test("a member with legacy permissions cannot access credentials", () => {
      const me = credentials(role, "member", legacyPermissions);
      expect(me.canEditServers("assigned")).toBe(true);
      checkProject(me, "assigned", false);
      checkProject(me, undefined, false);
      expect(me.canAccessDomainFiles(null)).toBe(false);
      expect(me.canViewAnySecrets()).toBe(false);
    });

    test.each(legacyPermissions)("group permission %s alone grants no credential access", (permission) => {
      const me = credentials(role, undefined, [permission]);
      checkProject(me, "another", false);
      expect(me.canAccessDomainFiles(null)).toBe(false);
      expect(me.canViewAnySecrets()).toBe(false);
    });
  });
});

describe("project BO assignment", () => {
  test.each(["superadmin", "project_admin"] as const)("%s can assign BOs globally", (role) => {
    const me = credentials(role);
    expect(me.canAssignProjectBo()).toBe(true);
    expect(me.canAssignProjectBo("another")).toBe(true);
  });

  test.each(["user", "office_admin"] as const)("%s needs ownership of the specific project", (role) => {
    const owner = credentials(role, "owner");
    expect(owner.canAssignProjectBo("assigned")).toBe(true);
    expect(owner.canAssignProjectBo("another")).toBe(false);
    expect(owner.canAssignProjectBo()).toBe(false);
    for (const projectRole of ["infra_bo", "app_bo", "member"] as const) {
      expect(credentials(role, projectRole, ["projects.edit"]).canAssignProjectBo("assigned")).toBe(false);
    }
  });
});

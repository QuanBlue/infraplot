import { createContext, useContext } from "react";
import type { Me, Permission } from "./api/types";

export const MeContext = createContext<Me | null>(null);

/** The signed-in user. The server enforces every permission; this only hides buttons. */
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe needs a signed-in user");
  return {
    user: me.user,
    isAdmin: me.user.role === "admin",
    can: (permission: Permission) => me.permissions.includes(permission),
  };
}

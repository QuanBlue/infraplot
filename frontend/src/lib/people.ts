import type { Contact } from "../api/types";

export function personLabel(account?: string | null, name?: string | null): string {
  return account?.trim() || name?.trim() || "—";
}

export function contactAccount(contact: Pick<Contact, "kind" | "account" | "username" | "email">): string {
  if (contact.kind === "team") return "";
  const email = contact.email.trim();
  const at = email.indexOf("@");
  return contact.account || contact.username?.trim() || (at > 0 && at < email.length - 1 ? email.slice(0, at).toLowerCase() : "");
}

export function personDetail(account?: string | null, ...details: (string | null | undefined)[]): string {
  return [account && `@${account}`, ...details].filter(Boolean).join(" · ");
}

import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuthStatus } from "../api/queries";

/** Permission keys (internal/access). */
export type Perm = "admin" | "library.manage" | "library.add" | "library.edit" | "library.delete" | "queue.manage" | "activity.view" | "requests.manage" | "requests.create" | "apps" | "download";

/** useAccount is the signed-in account and what it may do. */
export function useAccount() {
  const { data } = useAuthStatus();
  const account = data?.account;
  const perms = new Set<string>(account?.permissions ?? []);
  // the same bundles as the server: "Manage the library" is its parts, and
  // managing the queue includes seeing it
  if (perms.has("library.manage")) for (const p of ["library.add", "library.edit", "library.delete", "queue.manage", "activity.view"]) perms.add(p);
  if (perms.has("queue.manage")) perms.add("activity.view");
  /** can: the account has the permission (any of them, for a list). */
  const can = (p: Perm | Perm[]) => perms.has("admin") || (Array.isArray(p) ? p : [p]).some((x) => perms.has(x));
  return { account, can, isAdmin: can("admin"), name: account?.displayName || account?.username || "" };
}

/** useLogout signs this browser out and starts over at the login page. */
export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await api.POST("/api/v1/auth/logout");
    qc.clear();
    window.location.reload();
  };
}

/** useAccountPages are the pages of My account this account has, Profile first. */
export function useAccountPages() {
  const { account, can } = useAccount();
  const user = account?.kind === "user";
  return [
    { to: "/account", label: "Profile", show: true },
    { to: "/account/preferences", label: "Preferences", show: true },
    { to: "/account/languages", label: "Languages", show: true },
    { to: "/account/notifications", label: "Notifications", show: user },
    { to: "/account/apps", label: "Apps & servers", show: user || can("apps") },
    { to: "/account/data", label: "Your data", show: true },
    { to: "/account/security", label: "Security", show: user },
  ].filter((page) => page.show);
}

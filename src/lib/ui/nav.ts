/** Sidebar entries and route matching for the app shell (R22.1, R22.2). */

import { isPublicPath } from "@/lib/auth/routes";

export interface NavItem {
  label: string;
  href: string;
  /** Extra path prefixes that keep this entry highlighted. */
  alsoActiveFor?: readonly string[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  { label: "Dashboard", href: "/" },
  { label: "My Notes", href: "/notes", alsoActiveFor: ["/search", "/tags", "/templates", "/shared"] },
  { label: "My Subjects", href: "/subjects" },
  { label: "AI Study Assistant", href: "/ai", alsoActiveFor: ["/flashcards"] },
  { label: "Study Planner", href: "/planner", alsoActiveFor: ["/calendar"] },
  { label: "Tasks & Assignments", href: "/tasks", alsoActiveFor: ["/reminders"] },
  { label: "Goals & Progress", href: "/goals" },
  { label: "Settings", href: "/settings", alsoActiveFor: ["/notifications"] },
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** True when `pathname` belongs to the nav entry. The dashboard only matches "/" exactly. */
export function isNavActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/";
  return matchesPrefix(pathname, item.href) || (item.alsoActiveFor ?? []).some((p) => matchesPrefix(pathname, p));
}

/** The sidebar is shown on signed-in pages only, never on the auth forms. */
export function showsShell(pathname: string): boolean {
  return !isPublicPath(pathname);
}

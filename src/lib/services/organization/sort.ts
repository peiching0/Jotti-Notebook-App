/**
 * Page list ordering (pure).
 *
 * Requirement 15.10: pinned pages come before unpinned pages; within each
 * group pages are ordered by the selected key. Directions:
 *
 *   created / edited -> newest first
 *   subject / title  -> A to Z, case-insensitive; pages without a subject
 *                       come last under "subject"
 *
 * Ties break on the page id so the order is deterministic.
 */

export const PAGE_SORT_KEYS = ["created", "edited", "subject", "title"] as const;
export type PageSortKey = (typeof PAGE_SORT_KEYS)[number];

export function isPageSortKey(value: unknown): value is PageSortKey {
  return typeof value === "string" && (PAGE_SORT_KEYS as readonly string[]).includes(value);
}

export interface PageSummary {
  id: string;
  sectionId: string;
  title: string;
  pinned: boolean;
  favorite: boolean;
  /** ISO timestamps. */
  createdAt: string;
  lastEditedAt: string;
  subjectId: string | null;
  subjectName: string | null;
}

function compareText(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  // Case-only differences keep a stable, deterministic order.
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTime(a: string, b: string): number {
  // Newest first.
  return Date.parse(b) - Date.parse(a);
}

function byKey(key: PageSortKey, a: PageSummary, b: PageSummary): number {
  switch (key) {
    case "created":
      return compareTime(a.createdAt, b.createdAt);
    case "edited":
      return compareTime(a.lastEditedAt, b.lastEditedAt);
    case "title":
      return compareText(a.title, b.title);
    case "subject": {
      if (a.subjectName === null && b.subjectName === null) return 0;
      if (a.subjectName === null) return 1;
      if (b.subjectName === null) return -1;
      return compareText(a.subjectName, b.subjectName);
    }
  }
}

/** Returns a new array; the input is not modified. */
export function sortPages(pages: readonly PageSummary[], key: PageSortKey): PageSummary[] {
  return [...pages].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const primary = byKey(key, a, b);
    if (primary !== 0 && !Number.isNaN(primary)) return primary;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

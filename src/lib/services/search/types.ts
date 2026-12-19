/**
 * Shared search types and limits. Safe to import from client components.
 */

export const SEARCH_QUERY_MIN_LENGTH = 1;
export const SEARCH_QUERY_MAX_LENGTH = 200;
/** The database function returns at most this many rows. */
export const SEARCH_RESULT_LIMIT = 200;

export const SEARCH_RESULT_TYPES = ["page", "task", "event"] as const;
export type SearchResultType = (typeof SEARCH_RESULT_TYPES)[number];

export function isSearchResultType(value: unknown): value is SearchResultType {
  return typeof value === "string" && (SEARCH_RESULT_TYPES as readonly string[]).includes(value);
}

/** One matching item as the store reports it. */
export interface SearchHit {
  type: SearchResultType;
  id: string;
  title: string;
}

/** One matching item, ready to display and link to. */
export interface SearchResult extends SearchHit {
  href: string;
}

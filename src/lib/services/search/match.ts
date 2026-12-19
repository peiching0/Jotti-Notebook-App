/**
 * Pure reference implementation of the search rule (R8.1-R8.5).
 *
 * The real search runs in the database (`public.search_content`). This module
 * states the same rule in TypeScript so tests can use it as an oracle:
 *
 *   - the query is trimmed; its length must be 1 to 200 characters
 *   - a match is a case-insensitive, plain substring test (no wildcards)
 *   - only items owned by the caller are returned
 *   - results are ordered pages, tasks, events; then by lower-cased title
 *     (code unit order, like the database's "C" collation); then by id
 *   - at most 200 results are returned
 *
 * The database lower-cases with `lower()` and this module with
 * `toLowerCase()`. They agree for ASCII text, which is what the tests use
 * for case folding. Trimming covers ASCII whitespace in both.
 */

import {
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MIN_LENGTH,
  SEARCH_RESULT_LIMIT,
  SEARCH_RESULT_TYPES,
  type SearchHit,
  type SearchResultType,
} from "./types";

/** The query after trimming, or null when its length is not 1 to 200. */
export function normalizeQuery(query: string): string | null {
  const trimmed = query.trim();
  if (trimmed.length < SEARCH_QUERY_MIN_LENGTH || trimmed.length > SEARCH_QUERY_MAX_LENGTH) {
    return null;
  }
  return trimmed;
}

/** True when the trimmed query is a valid length and occurs in `haystack`, ignoring case. */
export function matchesQuery(haystack: string, query: string): boolean {
  const needle = normalizeQuery(query);
  if (needle === null) return false;
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/** An item in the in-memory corpus used by the oracle. */
export interface CorpusItem {
  type: SearchResultType;
  id: string;
  ownerId: string;
  title: string;
  /**
   * Further searchable text fields, each tested separately from the title and
   * from each other. A page lists its description and its content text (the
   * content's text nodes joined with a single space).
   */
  text: readonly string[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reference search over an in-memory corpus. */
export function searchCorpus(
  corpus: readonly CorpusItem[],
  ownerId: string,
  query: string
): SearchHit[] {
  if (normalizeQuery(query) === null) return [];

  return corpus
    .filter(
      (item) =>
        item.ownerId === ownerId &&
        [item.title, ...item.text].some((field) => matchesQuery(field, query))
    )
    .sort(
      (a, b) =>
        SEARCH_RESULT_TYPES.indexOf(a.type) - SEARCH_RESULT_TYPES.indexOf(b.type) ||
        compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) ||
        compareStrings(a.id, b.id)
    )
    .slice(0, SEARCH_RESULT_LIMIT)
    .map(({ type, id, title }) => ({ type, id, title }));
}

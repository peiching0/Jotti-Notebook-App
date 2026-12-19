/**
 * Search_Service: find a student's own pages, tasks and events by text.
 *
 * Requirements: 8.1-8.7.
 *
 *   - the query is trimmed and must be 1-200 characters; an empty or
 *     whitespace-only query is rejected and the store is not called (R8.1, R8.2)
 *   - the store matches case-insensitively as a plain substring over titles
 *     and page text, and returns only content the student owns, at most 200
 *     rows (R8.1, R8.4); the database function enforces ownership
 *   - no matches is a successful, empty result (R8.3)
 *   - each result carries its type and title, plus a link target (R8.5, R8.6)
 *   - a backend failure returns no results and `service_unavailable` (R8.7)
 *
 * This module is free of I/O.
 */

import { type Result, ok, err } from "@/lib/core/result";
import type { StoreError } from "@/lib/services/organization/service";
import {
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MIN_LENGTH,
  type SearchHit,
  type SearchResult,
  type SearchResultType,
} from "./types";

export type { StoreError, SearchResult };

/**
 * The persistence port. It runs as the signed-in student and receives the
 * trimmed query.
 */
export interface SearchStore {
  /**
   * Items owned by the student whose title or text contains `query` as a
   * case-insensitive substring, ordered pages, tasks, events, then by title.
   */
  search(query: string): Promise<{ data: SearchHit[] | null; error: StoreError | null }>;
}

export interface SearchService {
  search(query: string): Promise<Result<SearchResult[]>>;
}

const HREFS: Record<SearchResultType, (id: string) => string> = {
  page: (id) => `/notes/${id}`,
  task: () => "/tasks",
  event: () => "/calendar",
};

export function hrefForResult(type: SearchResultType, id: string): string {
  return HREFS[type](id);
}

const unavailable = <T>() =>
  err<T>("service_unavailable", "The search could not be completed. Please try again.");

export function createSearchService(store: SearchStore): SearchService {
  return {
    async search(query) {
      const trimmed = query.trim();
      if (trimmed.length < SEARCH_QUERY_MIN_LENGTH) {
        return err<SearchResult[]>(
          "validation",
          `A non-empty search term is required (${SEARCH_QUERY_MIN_LENGTH} to ${SEARCH_QUERY_MAX_LENGTH} characters).`,
          "query"
        );
      }
      if (trimmed.length > SEARCH_QUERY_MAX_LENGTH) {
        return err<SearchResult[]>(
          "validation",
          `The search term must be between ${SEARCH_QUERY_MIN_LENGTH} and ${SEARCH_QUERY_MAX_LENGTH} characters.`,
          "query"
        );
      }

      let response: Awaited<ReturnType<SearchStore["search"]>>;
      try {
        response = await store.search(trimmed);
      } catch {
        return unavailable<SearchResult[]>();
      }
      if (response.error || !response.data) return unavailable<SearchResult[]>();

      return ok(
        response.data.map((hit) => ({
          type: hit.type,
          id: hit.id,
          title: hit.title,
          href: hrefForResult(hit.type, hit.id),
        }))
      );
    },
  };
}

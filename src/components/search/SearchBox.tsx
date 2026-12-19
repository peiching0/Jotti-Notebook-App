import { SEARCH_QUERY_MAX_LENGTH } from "@/lib/services/search/types";

/**
 * Search form. A plain GET form: submitting navigates to `/search?q=...`, and
 * the server page runs the search. The input always shows the submitted query,
 * including when the search was rejected or failed (R8.7).
 */
export function SearchBox({ query, error }: { query: string; error?: string }) {
  const hintId = "search-hint";
  const errorId = "search-error";

  return (
    <form action="/search" method="get" role="search" className="card space-y-2">
      <label htmlFor="search-input" className="block text-sm font-semibold text-ink">
        Search
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          // Remount when the submitted query changes so the field shows it.
          key={query}
          id="search-input"
          name="q"
          type="search"
          defaultValue={query}
          placeholder="Search pages, tasks and events"
          autoComplete="off"
          autoFocus={query.length === 0}
          className="input-field min-w-0 flex-1"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        />
        <button type="submit" className="btn-primary px-4 py-2 text-sm">
          Search
        </button>
      </div>
      <p id={hintId} className="text-xs text-ink-muted">
        Finds your own pages, tasks and events by title or text. Up to {SEARCH_QUERY_MAX_LENGTH}{" "}
        characters.
      </p>
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : null}
    </form>
  );
}

import Link from "next/link";
import { SEARCH_RESULT_LIMIT } from "@/lib/services/search/types";
import type { SearchResult, SearchResultType } from "@/lib/services/search/types";

const TYPE_LABELS: Record<SearchResultType, string> = {
  page: "Page",
  task: "Task",
  event: "Event",
};

const TYPE_BADGE_CLASSES: Record<SearchResultType, string> = {
  page: "bg-sky-soft text-ink",
  task: "bg-emerald-100 text-emerald-800",
  event: "bg-amber-100 text-amber-800",
};

/** The results of a successful search, or the "no results" message (R8.3, R8.5). */
export function SearchResults({ query, results }: { query: string; results: SearchResult[] }) {
  if (results.length === 0) {
    return (
      <div role="status" className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
        <p className="font-semibold text-ink">No results for “{query}”</p>
        <p className="mt-1">Try a different word or a shorter search term.</p>
      </div>
    );
  }

  return (
    <section aria-label="Search results" className="space-y-3">
      <p role="status" className="text-sm text-ink-muted">
        {results.length === 1 ? "1 result" : `${results.length} results`} for “{query}”
        {results.length >= SEARCH_RESULT_LIMIT
          ? ` (showing the first ${SEARCH_RESULT_LIMIT})`
          : null}
      </p>
      <ul className="space-y-2">
        {results.map((result) => (
          <li key={`${result.type}:${result.id}`}>
            <Link
              href={result.href}
              className="card flex items-center gap-3 px-4 py-3 hover:bg-sky-softer"
            >
              <span
                className={`shrink-0 rounded-pill px-2 py-0.5 text-xs font-semibold ${TYPE_BADGE_CLASSES[result.type]}`}
              >
                {TYPE_LABELS[result.type]}
              </span>
              <span className="min-w-0 truncate text-ink">{result.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

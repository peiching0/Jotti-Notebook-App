import Link from "next/link";
import { SearchBox } from "@/components/search/SearchBox";
import { SearchResults } from "@/components/search/SearchResults";
import { getSearchService } from "@/lib/services/search";

export const metadata = { title: "Search · Jotti" };

type SearchParams = { q?: string | string[] };

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const raw = Array.isArray(searchParams.q) ? searchParams.q[0] : searchParams.q;
  // `q` is absent on a first visit; it is present (possibly empty) once submitted.
  const submitted = raw !== undefined;
  const query = raw ?? "";

  const result = submitted ? await getSearchService().search(query) : null;
  const validationMessage =
    result && !result.ok && result.error.code === "validation" ? result.error.message : undefined;
  const failed = result !== null && !result.ok && result.error.code !== "validation";

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Search</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      <div className="space-y-6">
        <SearchBox query={query} error={validationMessage} />

        {failed ? (
          <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
            <p className="font-semibold">The search could not be completed.</p>
            <p className="mt-1">Please check your connection and try again.</p>
          </div>
        ) : null}

        {result && result.ok ? (
          <SearchResults query={query.trim()} results={result.value} />
        ) : null}
      </div>
    </main>
  );
}

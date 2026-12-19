import Link from "next/link";
import { TagManager } from "@/components/tags/TagManager";
import { getTagService } from "@/lib/services/tags";

export const metadata = { title: "Tags · Jotti" };

export default async function TagsPage() {
  const result = await getTagService().listTags();

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Tags</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {result.ok ? (
        <TagManager initialTags={result.value} />
      ) : (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Your tags could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/tags" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      )}
    </main>
  );
}

import Link from "next/link";
import { Suspense } from "react";
import { NotebookTree } from "@/components/notes/NotebookTree";
import { getOrganizationService } from "@/lib/services/organization";

/** Loads the signed-in student's tree; shows an error state if that fails (R22.6). */
async function TreePanel() {
  const result = await getOrganizationService().loadTree();

  if (!result.ok) {
    return (
      <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
        <p className="font-semibold">Your notebooks could not be loaded.</p>
        <p className="mt-1">Please check your connection and try again.</p>
        <a href="/notes" className="mt-3 inline-block font-semibold underline">
          Reload
        </a>
      </div>
    );
  }

  return <NotebookTree tree={result.value} />;
}

/** Shown while the tree loads (R22.5). */
function TreeSkeleton() {
  return (
    <div role="status" aria-label="Loading notebooks" className="space-y-2 animate-pulse">
      <div className="h-5 w-24 rounded bg-sky-soft" />
      <div className="h-8 rounded-xl bg-sky-softer" />
      <div className="ml-4 h-8 rounded-xl bg-sky-softer" />
      <div className="ml-8 h-8 rounded-xl bg-sky-softer" />
    </div>
  );
}

export default function NotesLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="w-full border-b border-sky-soft bg-white p-4 md:min-h-screen md:w-80 md:shrink-0 md:border-b-0 md:border-r">
        <div className="mb-4 flex items-center justify-between">
          <Link href="/" className="text-2xl font-bold text-sky-deep">
            Jotti
          </Link>
          <div className="flex items-center gap-1">
            <Link href="/templates" className="btn-ghost px-3 py-1 text-sm">
              Templates
            </Link>
            <Link href="/shared" className="btn-ghost px-3 py-1 text-sm">
              Shared
            </Link>
            <Link href="/settings" className="btn-ghost px-3 py-1 text-sm">
              Settings
            </Link>
          </div>
        </div>
        <Suspense fallback={<TreeSkeleton />}>
          <TreePanel />
        </Suspense>
      </aside>
      <main className="min-w-0 flex-1 p-6">{children}</main>
    </div>
  );
}

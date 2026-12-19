import Link from "next/link";
import { AccessBadge } from "@/components/sharing/AccessBadge";
import { getSharingService } from "@/lib/services/sharing";
import type { SharedWithMe } from "@/lib/services/sharing/types";

export const metadata = { title: "Shared with me · Jotti" };

function itemHref(item: SharedWithMe): string {
  return item.itemType === "page" ? `/notes/${item.itemId}` : `/shared/notebooks/${item.itemId}`;
}

export default async function SharedPage() {
  const result = await getSharingService().listSharedWithMe();

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Shared with me</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {!result.ok ? (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Shared items could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/shared" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      ) : result.value.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">Nothing has been shared with you yet</p>
          <p className="mt-1">When a classmate shares a notebook or page, it will show up here.</p>
        </div>
      ) : (
        <ul aria-label="Items shared with you" className="space-y-2">
          {result.value.map((item) => (
            <li
              key={item.shareId}
              className="flex flex-wrap items-center gap-2 rounded-xl bg-sky-softer px-3 py-2"
            >
              <span className="rounded-pill bg-white px-2 py-0.5 text-xs font-semibold text-ink-muted">
                {item.itemType === "page" ? "Page" : "Notebook"}
              </span>
              <Link
                href={itemHref(item)}
                className="min-w-0 flex-1 break-words text-sm font-medium text-ink hover:underline"
              >
                {item.title}
              </Link>
              <AccessBadge level={item.level} />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

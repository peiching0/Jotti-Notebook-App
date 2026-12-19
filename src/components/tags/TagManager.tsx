"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { createTagAction } from "@/app/tags/actions";
import type { Tag } from "@/lib/services/tags/types";

const MAX_NAME_LENGTH = 50;

function sortByName(tags: readonly Tag[]): Tag[] {
  return [...tags].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

export function TagManager({ initialTags }: { initialTags: Tag[] }) {
  const router = useRouter();
  const [tags, setTags] = useState<Tag[]>(() => sortByName(initialTags));
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setTags(sortByName(initialTags));
  }, [initialTags]);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const result = await createTagAction(name);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const created = result.value;
      setTags((prev) =>
        sortByName(prev.some((t) => t.id === created.id) ? prev : [...prev, created])
      );
      setName("");
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-6">
      <form
        className="card space-y-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
          Create tag
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={inputId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={pending}
            placeholder="Tag name"
            autoComplete="off"
            className="input-field min-w-0 flex-1"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          />
          <button type="submit" disabled={pending} className="btn-primary px-4 py-2 text-sm">
            {pending ? "Creating…" : "Create tag"}
          </button>
        </div>
        <p id={hintId} className="text-xs text-ink-muted">
          Up to {MAX_NAME_LENGTH} characters.
        </p>
        {error ? (
          <p id={errorId} role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        ) : null}
      </form>

      {tags.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No tags yet</p>
          <p className="mt-1">Create your first tag above to start organizing your content.</p>
        </div>
      ) : (
        <ul aria-label="Your tags" className="flex flex-wrap gap-2">
          {tags.map((tag) => (
            <li key={tag.id}>
              <Link
                href={`/tags/${tag.id}`}
                className="inline-block rounded-pill bg-sky-soft px-3 py-1 text-sm text-ink hover:bg-sky-softer"
              >
                {tag.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

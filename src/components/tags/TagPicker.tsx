"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { associateTagAction, removeTagAction } from "@/app/tags/actions";
import type { Tag, TargetType } from "@/lib/services/tags/types";

interface TagPickerProps {
  targetType: TargetType;
  targetId: string;
  initialTags: Tag[];
  allTags: Tag[];
  canEdit: boolean;
}

function sortByName(tags: readonly Tag[]): Tag[] {
  return [...tags].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

export function TagPicker({ targetType, targetId, initialTags, allTags, canEdit }: TagPickerProps) {
  const [attached, setAttached] = useState<Tag[]>(() => sortByName(initialTags));
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const selectId = useId();

  useEffect(() => {
    setAttached(sortByName(initialTags));
  }, [initialTags]);

  const available = allTags.filter((tag) => !attached.some((a) => a.id === tag.id));
  // Fall back to the first available tag when nothing (or a stale tag) is selected.
  const selectedId = available.some((t) => t.id === selected) ? selected : (available[0]?.id ?? "");

  async function run(action: () => Promise<{ ok: boolean; message?: string }>, onDone: () => void) {
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.message ?? "Something went wrong. Please try again.");
        return;
      }
      onDone();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  function add() {
    const tag = available.find((t) => t.id === selectedId);
    if (!tag) return;
    void run(
      async () => {
        const result = await associateTagAction(tag.id, targetType, targetId);
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      },
      () => {
        setAttached((prev) => (prev.some((t) => t.id === tag.id) ? prev : sortByName([...prev, tag])));
        setSelected("");
      }
    );
  }

  function remove(tag: Tag) {
    void run(
      async () => {
        const result = await removeTagAction(tag.id, targetType, targetId);
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      },
      () => setAttached((prev) => prev.filter((t) => t.id !== tag.id))
    );
  }

  return (
    <section aria-label="Tags" className="space-y-2">
      {attached.length === 0 ? (
        !canEdit ? <p className="text-sm text-ink-muted">No tags</p> : null
      ) : (
        <ul aria-label="Applied tags" className="flex flex-wrap gap-2">
          {attached.map((tag) => (
            <li
              key={tag.id}
              className="inline-flex items-center gap-1 rounded-pill bg-sky-soft py-0.5 pl-3 pr-1 text-sm text-ink"
            >
              <Link href={`/tags/${tag.id}`} className="hover:underline">
                {tag.name}
              </Link>
              {canEdit ? (
                <button
                  type="button"
                  onClick={() => remove(tag)}
                  disabled={pending}
                  aria-label={`Remove tag ${tag.name}`}
                  className="rounded-pill px-2 text-ink-muted hover:bg-white hover:text-ink disabled:opacity-50"
                >
                  ×
                </button>
              ) : (
                <span className="pr-2" aria-hidden="true" />
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        allTags.length === 0 ? (
          <p className="text-sm text-ink-muted">
            You have no tags yet.{" "}
            <Link href="/tags" className="font-semibold underline">
              Create a new tag
            </Link>
          </p>
        ) : (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <label htmlFor={selectId} className="sr-only">
              Add tag
            </label>
            <select
              id={selectId}
              value={selectedId}
              onChange={(event) => setSelected(event.target.value)}
              disabled={pending || available.length === 0}
              className="input-field w-auto py-1.5 text-sm"
            >
              {available.length === 0 ? <option value="">All tags added</option> : null}
              {available.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={pending || available.length === 0}
              className="btn-primary px-3 py-1 text-sm"
            >
              {pending ? "Saving…" : "Add"}
            </button>
          </form>
        )
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : null}
    </section>
  );
}

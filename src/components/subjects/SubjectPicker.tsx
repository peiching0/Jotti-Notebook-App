"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { assignPageSubjectAction } from "@/app/subjects/actions";
import type { Subject } from "@/lib/services/subjects/types";

interface SubjectPickerProps {
  pageId: string;
  subjects: Subject[];
  currentSubjectId: string | null;
  canEdit: boolean;
}

const GENERIC_ERROR = "Something went wrong. Please try again.";

function ColorDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-3 w-3 shrink-0 rounded-full border border-black/10"
      style={{ backgroundColor: color }}
    />
  );
}

export function SubjectPicker({ pageId, subjects, currentSubjectId, canEdit }: SubjectPickerProps) {
  const [current, setCurrent] = useState<string | null>(currentSubjectId);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const selectId = useId();

  useEffect(() => {
    setCurrent(currentSubjectId);
  }, [currentSubjectId]);

  const currentSubject = subjects.find((s) => s.id === current) ?? null;

  async function change(value: string) {
    const next = value === "" ? null : value;
    const previous = current;
    setCurrent(next);
    setPending(true);
    setError(null);
    try {
      const result = await assignPageSubjectAction(pageId, next);
      if (!result.ok) {
        setCurrent(previous);
        setError(result.message);
      }
    } catch {
      setCurrent(previous);
      setError(GENERIC_ERROR);
    } finally {
      setPending(false);
    }
  }

  if (!canEdit) {
    return (
      <section aria-label="Subject" className="flex items-center gap-2 text-sm text-ink-muted">
        {currentSubject ? (
          <>
            <ColorDot color={currentSubject.color} />
            <Link href={`/subjects/${currentSubject.id}`} className="text-ink hover:underline">
              {currentSubject.name}
            </Link>
          </>
        ) : (
          <span>No subject</span>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Subject" className="space-y-2">
      {subjects.length === 0 ? (
        <p className="text-sm text-ink-muted">
          You have no subjects yet.{" "}
          <Link href="/subjects" className="font-semibold underline">
            Create a subject
          </Link>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {currentSubject ? <ColorDot color={currentSubject.color} /> : null}
          <label htmlFor={selectId} className="sr-only">
            Subject
          </label>
          <select
            id={selectId}
            value={currentSubject ? currentSubject.id : ""}
            onChange={(event) => void change(event.target.value)}
            disabled={pending}
            className="input-field w-auto py-1.5 text-sm"
          >
            <option value="">No subject</option>
            {subjects.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.name}
              </option>
            ))}
          </select>
          {pending ? <span className="text-xs text-ink-muted">Saving…</span> : null}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : null}
    </section>
  );
}

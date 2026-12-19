"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  createSubjectAction,
  editSubjectAction,
  removeSubjectAction,
} from "@/app/subjects/actions";
import {
  DEFAULT_SUBJECT_COLOR,
  type Subject,
  type SubjectActionResult,
  type SubjectWithCount,
} from "@/lib/services/subjects/types";
import { SubjectForm, type SubjectFormValues } from "./SubjectForm";

const GENERIC_ERROR = "Something went wrong. Please try again.";

const EMPTY_FORM: SubjectFormValues = { name: "", color: DEFAULT_SUBJECT_COLOR, description: "" };

function sortSubjects(subjects: readonly SubjectWithCount[]): SubjectWithCount[] {
  return [...subjects].sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function pagesLabel(count: number): string {
  return `${count} ${count === 1 ? "page" : "pages"}`;
}

export function SubjectManager({ initialSubjects }: { initialSubjects: SubjectWithCount[] }) {
  const router = useRouter();
  const [subjects, setSubjects] = useState<SubjectWithCount[]>(() => sortSubjects(initialSubjects));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setSubjects(sortSubjects(initialSubjects));
  }, [initialSubjects]);

  /** Runs an action with the pending flag set, turning thrown errors into a result. */
  async function run<T>(action: () => Promise<SubjectActionResult<T>>): Promise<SubjectActionResult<T>> {
    setPending(true);
    setBanner(null);
    try {
      return await action();
    } catch {
      return { ok: false, message: GENERIC_ERROR };
    } finally {
      setPending(false);
    }
  }

  async function create(values: SubjectFormValues): Promise<SubjectActionResult<Subject>> {
    const result = await run(() => createSubjectAction(values));
    if (result.ok && result.value) {
      const created: SubjectWithCount = { ...result.value, pageCount: 0 };
      setSubjects((prev) =>
        sortSubjects(prev.some((s) => s.id === created.id) ? prev : [...prev, created])
      );
      router.refresh();
    }
    return result;
  }

  async function edit(
    subject: SubjectWithCount,
    values: SubjectFormValues
  ): Promise<SubjectActionResult<Subject>> {
    const result = await run(() => editSubjectAction(subject.id, values));
    if (result.ok && result.value) {
      const updated = result.value;
      setSubjects((prev) =>
        sortSubjects(
          prev.map((s) => (s.id === updated.id ? { ...updated, pageCount: s.pageCount } : s))
        )
      );
      setEditingId(null);
      router.refresh();
    }
    return result;
  }

  async function remove(subject: SubjectWithCount) {
    const result = await run(() => removeSubjectAction(subject.id));
    if (!result.ok) {
      setBanner(result.message);
      return;
    }
    setSubjects((prev) => prev.filter((s) => s.id !== subject.id));
    setConfirmingId(null);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <section className="card" aria-label="Create subject">
        <h2 className="mb-3 text-lg font-semibold text-ink">Create subject</h2>
        <SubjectForm
          initial={EMPTY_FORM}
          heading="Create subject"
          submitLabel="Create subject"
          pendingLabel="Creating…"
          pending={pending}
          clearOnSuccess
          onSubmit={create}
        />
      </section>

      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      {subjects.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No subjects yet</p>
          <p className="mt-1">Create your first subject above to group your notes by course.</p>
        </div>
      ) : (
        <ul aria-label="Your subjects" className="space-y-3">
          {subjects.map((subject) => (
            <li
              key={subject.id}
              className="card border-l-8"
              style={{ borderLeftColor: subject.color }}
            >
              {editingId === subject.id ? (
                <SubjectForm
                  initial={{
                    name: subject.name,
                    color: subject.color,
                    description: subject.description,
                  }}
                  heading={`Edit ${subject.name}`}
                  submitLabel="Save"
                  pendingLabel="Saving…"
                  pending={pending}
                  autoFocus
                  onSubmit={(values) => edit(subject, values)}
                  onCancel={() => setEditingId(null)}
                />
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="break-words text-lg font-semibold text-ink">
                        <Link href={`/subjects/${subject.id}`} className="hover:underline">
                          {subject.name}
                        </Link>
                      </h3>
                      <p className="text-sm text-ink-muted">{pagesLabel(subject.pageCount)}</p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="inline-block h-5 w-5 shrink-0 rounded-full border border-black/10"
                      style={{ backgroundColor: subject.color }}
                    />
                  </div>
                  {subject.description ? (
                    <p className="whitespace-pre-wrap break-words text-sm text-ink-muted">
                      {subject.description}
                    </p>
                  ) : null}

                  {confirmingId === subject.id ? (
                    <div role="group" aria-label={`Delete ${subject.name}`} className="space-y-2">
                      <p className="text-sm text-ink">
                        Delete “{subject.name}”? Its {pagesLabel(subject.pageCount)} will be kept
                        and will no longer belong to any subject.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void remove(subject)}
                          disabled={pending}
                          className="rounded-pill bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {pending ? "Deleting…" : "Delete subject"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingId(null)}
                          disabled={pending}
                          className="btn-ghost px-4 py-1.5 text-sm"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Link href={`/subjects/${subject.id}`} className="btn-ghost px-3 py-1 text-sm">
                        View pages
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setConfirmingId(null);
                          setEditingId(subject.id);
                        }}
                        disabled={pending}
                        aria-label={`Edit ${subject.name}`}
                        className="btn-ghost px-3 py-1 text-sm"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setEditingId(null);
                          setConfirmingId(subject.id);
                        }}
                        disabled={pending}
                        aria-label={`Delete ${subject.name}`}
                        className="btn-ghost px-3 py-1 text-sm text-rose-700"
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

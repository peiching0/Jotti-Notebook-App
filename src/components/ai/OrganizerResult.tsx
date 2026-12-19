"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  ApplyOrganizationOutcome,
  ApplyOrganizationRequest,
  OrganizerResult as OrganizerResultData,
  PartOutcome,
} from "@/lib/ai/types";
import { applyOrganization } from "./aiClient";

interface OrganizerResultProps {
  result: OrganizerResultData;
  /** The page the suggestions came from; null when the source was pasted text. */
  pageId: string | null;
}

function partLine(label: string, part: PartOutcome): { text: string; failed: boolean } {
  if (part.status === "applied") return { text: `${label} applied.`, failed: false };
  if (part.status === "skipped") return { text: `${label} skipped.`, failed: false };
  return { text: `${label} failed: ${part.message}`, failed: true };
}

export function OrganizerResult({ result, pageId }: OrganizerResultProps) {
  const router = useRouter();
  const abortRef = useRef<AbortController | null>(null);
  const [useSubject, setUseSubject] = useState(result.subject !== null && result.subject.trim() !== "");
  const [checkedTags, setCheckedTags] = useState<Set<string>>(() => new Set(result.tags));
  const [replaceContent, setReplaceContent] = useState(false);
  const [applying, setApplying] = useState(false);
  const [outcome, setOutcome] = useState<ApplyOrganizationOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const hasSubject = result.subject !== null && result.subject.trim() !== "";
  const hasStructure = result.structuredMarkdown.trim() !== "";
  const nothingSelected = !(hasSubject && useSubject) && checkedTags.size === 0 && !(hasStructure && replaceContent);

  function toggleTag(tag: string, checked: boolean) {
    setCheckedTags((current) => {
      const next = new Set(current);
      if (checked) next.add(tag);
      else next.delete(tag);
      return next;
    });
  }

  async function apply() {
    if (!pageId || applying) return;
    const request: ApplyOrganizationRequest = { pageId };
    if (hasSubject && useSubject) request.subject = result.subject;
    request.tags = result.tags.filter((tag) => checkedTags.has(tag));
    if (hasStructure && replaceContent) request.structuredMarkdown = result.structuredMarkdown;

    const controller = new AbortController();
    abortRef.current = controller;
    setApplying(true);
    setError(null);
    setOutcome(null);
    const response = await applyOrganization(request, controller.signal);
    if (controller.signal.aborted) return;
    setApplying(false);
    if (!response.ok) {
      setError(response.message);
      return;
    }
    setOutcome(response.value);
    const o = response.value;
    const anyApplied =
      o.subject.status === "applied" || o.content.status === "applied" || o.tags.some((tag) => tag.ok);
    if (anyApplied) router.refresh();
  }

  const outcomeLines = outcome
    ? [
        partLine("Subject", outcome.subject),
        ...outcome.tags.map((tag) => ({
          text: tag.ok
            ? `Tag “${tag.name}” applied.`
            : `Tag “${tag.name}” failed${tag.message ? `: ${tag.message}` : "."}`,
          failed: !tag.ok,
        })),
        partLine("Content", outcome.content),
      ]
    : [];

  return (
    <div className="space-y-4">
      <section aria-label="Suggested subject">
        <h3 className="text-sm font-semibold text-ink">Suggested subject</h3>
        <p className="mt-1 text-ink">
          {hasSubject ? result.subject : <span className="text-ink-muted">No subject suggested</span>}
        </p>
        {hasSubject ? (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={useSubject}
              disabled={applying}
              onChange={(event) => setUseSubject(event.target.checked)}
            />
            Use suggested subject
          </label>
        ) : null}
      </section>

      {result.categories.length > 0 ? (
        <section aria-label="Categories">
          <h3 className="text-sm font-semibold text-ink">Categories</h3>
          <ul className="mt-1 flex flex-wrap gap-2">
            {result.categories.map((category, index) => (
              <li key={`${category}-${index}`} className="rounded-pill bg-sky-soft px-3 py-1 text-sm">
                {category}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Suggested tags">
        <h3 className="text-sm font-semibold text-ink">Suggested tags</h3>
        {result.tags.length === 0 ? (
          <p className="mt-1 text-sm text-ink-muted">No tags suggested.</p>
        ) : (
          <ul className="mt-1 flex flex-wrap gap-2">
            {result.tags.map((tag, index) => (
              <li key={`${tag}-${index}`}>
                <label className="flex items-center gap-2 rounded-pill bg-sky-softer px-3 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={checkedTags.has(tag)}
                    disabled={applying}
                    onChange={(event) => toggleTag(tag, event.target.checked)}
                  />
                  {tag}
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>

      {hasStructure ? (
        <section aria-label="Structured version">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={replaceContent}
              disabled={applying}
              onChange={(event) => setReplaceContent(event.target.checked)}
            />
            Replace the page content with the structured version
          </label>
          <p className="mt-1 text-xs text-rose-600">This replaces the whole page. You can&apos;t undo it here.</p>
          <details className="mt-2 rounded-xl bg-sky-softer p-3">
            <summary className="cursor-pointer text-sm font-semibold">Preview the structured version</summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm">
              {result.structuredMarkdown}
            </pre>
          </details>
        </section>
      ) : null}

      {pageId ? (
        <div>
          <button
            type="button"
            className="btn-primary"
            disabled={applying || nothingSelected}
            onClick={() => void apply()}
          >
            {applying ? "Applying…" : "Apply selected suggestions"}
          </button>
        </div>
      ) : (
        <p className="text-sm text-ink-muted">Choose a page to apply these suggestions.</p>
      )}

      {error ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </p>
      ) : null}

      {outcome ? (
        <div className="space-y-1 text-sm">
          {outcomeLines.map((line, index) =>
            line.failed ? (
              <p key={index} role="alert" className="text-rose-600">
                {line.text}
              </p>
            ) : (
              <p key={index} role="status" className="text-ink">
                {line.text}
              </p>
            ),
          )}
          {pageId ? (
            <p>
              <Link href={`/notes/${pageId}`} className="font-semibold text-sky-deep underline">
                Open the page
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

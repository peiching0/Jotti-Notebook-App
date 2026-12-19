"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { MAX_IMPORT_BYTES } from "@/lib/export/types";

const GENERIC_ERROR = "The import could not be completed. Please try again.";
const TOO_LARGE = "The file is larger than 25 megabytes.";

interface ImportButtonProps {
  sectionId: string;
  sectionName: string;
}

/** Imports a Markdown or plain-text file as new pages in a section (R11.5-R11.9). */
export function ImportButton({ sectionId, sectionName }: ImportButtonProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function onChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    setError(null);
    setNotice(null);

    if (file.size > MAX_IMPORT_BYTES) {
      setError(TOO_LARGE);
      input.value = "";
      return;
    }

    setBusy(true);
    try {
      const form = new FormData();
      form.append("sectionId", sectionId);
      form.append("file", file);
      const response = await fetch("/api/import", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });

      if (!response.ok) {
        let message = GENERIC_ERROR;
        try {
          const body = (await response.json()) as { error?: { message?: unknown } };
          if (typeof body.error?.message === "string" && body.error.message.length > 0) {
            message = body.error.message;
          }
        } catch {
          // Keep the generic message.
        }
        setError(message);
        return;
      }

      let count = 1;
      try {
        const body = (await response.json()) as { pages?: unknown };
        if (Array.isArray(body.pages)) count = body.pages.length;
      } catch {
        // Keep the default count.
      }
      setNotice(`Imported ${count} ${count === 1 ? "page" : "pages"}`);
      router.refresh();
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setBusy(false);
      input.value = "";
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <input
        ref={inputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => void onChange(event)}
      />
      <button
        type="button"
        className="btn-ghost px-3 py-1 text-xs"
        aria-label={`Import a file into ${sectionName}`}
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        Import file
      </button>
      <span aria-live="polite" className="text-xs text-ink-muted">
        {busy ? "Importing…" : notice}
      </span>
      {error ? (
        <span role="alert" className="text-xs text-rose-600">
          {error}
        </span>
      ) : null}
    </span>
  );
}

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { quickCreateNoteAction } from "@/app/dashboard/actions";

/** Creates an untitled note and opens it (R14.6). */
export function QuickCreateNote({ variant = "primary" }: { variant?: "primary" | "inline" }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function create() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await quickCreateNoteAction();
        if (result.ok) {
          router.push(`/notes/${result.value.pageId}`);
        } else {
          setError(result.message);
        }
      } catch {
        setError("The note could not be created. Try again.");
      }
    });
  }

  return (
    <div className={variant === "inline" ? "inline-flex flex-col gap-1" : "flex flex-col gap-2"}>
      <button
        type="button"
        onClick={create}
        disabled={pending}
        className={variant === "primary" ? "btn-primary" : "btn-ghost"}
      >
        {pending ? "Creating…" : "New note"}
      </button>
      {error ? (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}

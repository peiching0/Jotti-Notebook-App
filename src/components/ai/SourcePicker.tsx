"use client";

import { AI_INPUT_MAX, type AiTool } from "@/lib/ai/types";

export interface PageOption {
  id: string;
  title: string;
}

export type SourceMode = "page" | "text";

interface SourcePickerProps {
  tool: AiTool;
  pages: PageOption[];
  mode: SourceMode;
  onModeChange: (mode: SourceMode) => void;
  pageId: string;
  onPageIdChange: (pageId: string) => void;
  text: string;
  onTextChange: (text: string) => void;
  /** Shown when the student tried to run with empty pasted text. */
  showEmptyWarning: boolean;
  disabled?: boolean;
}

export function SourcePicker({
  tool,
  pages,
  mode,
  onModeChange,
  pageId,
  onPageIdChange,
  text,
  onTextChange,
  showEmptyWarning,
  disabled = false,
}: SourcePickerProps) {
  const trimmedLength = text.trim().length;
  const overLimit = trimmedLength > AI_INPUT_MAX;
  const textLabel = tool === "explain" ? "Concept or passage to explain" : "Text to use";

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Source" className="flex flex-wrap gap-2">
        {(
          [
            ["page", "A page of mine"],
            ["text", "Paste text"],
          ] as const
        ).map(([value, label]) => {
          const checked = mode === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              onClick={() => onModeChange(value)}
              className={`rounded-pill px-4 py-1.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-accent disabled:opacity-60 ${
                checked ? "bg-sky-deep text-white" : "bg-sky-softer text-ink-muted hover:bg-sky-soft"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {mode === "page" ? (
        <div>
          <label htmlFor="ai-page" className="mb-1 block text-sm font-semibold text-ink">
            Page
          </label>
          <select
            id="ai-page"
            className="input-field"
            value={pageId}
            disabled={disabled}
            onChange={(event) => onPageIdChange(event.target.value)}
          >
            <option value="">Choose a page</option>
            {pages.map((page) => (
              <option key={page.id} value={page.id}>
                {page.title.trim().length > 0 ? page.title : "Untitled page"}
              </option>
            ))}
          </select>
          {pages.length === 0 ? (
            <p className="mt-1 text-xs text-ink-muted">You have no pages yet. Switch to “Paste text”.</p>
          ) : null}
        </div>
      ) : (
        <div>
          <label htmlFor="ai-text" className="mb-1 block text-sm font-semibold text-ink">
            {textLabel}
          </label>
          <textarea
            id="ai-text"
            className="input-field min-h-[10rem] resize-y"
            value={text}
            disabled={disabled}
            aria-describedby="ai-text-count"
            aria-invalid={overLimit || showEmptyWarning ? true : undefined}
            onChange={(event) => onTextChange(event.target.value)}
          />
          <p
            id="ai-text-count"
            className={`mt-1 text-xs ${overLimit ? "font-semibold text-rose-600" : "text-ink-muted"}`}
          >
            {trimmedLength.toLocaleString("en-US")} / {AI_INPUT_MAX.toLocaleString("en-US")}
          </p>
          {overLimit ? (
            <p role="alert" className="mt-1 text-sm text-rose-600">
              This text is longer than {AI_INPUT_MAX.toLocaleString("en-US")} characters. Shorten it and try
              again.
            </p>
          ) : null}
          {showEmptyWarning && trimmedLength === 0 ? (
            <p role="alert" className="mt-1 text-sm text-rose-600">
              Please paste some text first.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

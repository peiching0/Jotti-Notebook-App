"use client";

import { useEffect, useRef, useState } from "react";
import { AI_TIMEOUT_MS, type AiResult, type AiTool } from "@/lib/ai/types";
import { runAiTool, type AiSource } from "./aiClient";
import { ResultView } from "./ResultView";
import { SourcePicker, type PageOption, type SourceMode } from "./SourcePicker";
import { TOOL_INFO, ToolPicker } from "./ToolPicker";

/** Wait slightly longer than the server so its own timeout message wins (R18.10). */
const CLIENT_TIMEOUT_MS = AI_TIMEOUT_MS + 5_000;
const TIMEOUT_MESSAGE = "The AI did not respond in time. Nothing was changed.";

interface AiAssistantProps {
  pages: PageOption[];
}

interface ShownResult {
  requestId: number;
  result: AiResult;
  pageId: string | null;
  pageTitle: string | null;
}

export function AiAssistant({ pages }: AiAssistantProps) {
  const [tool, setTool] = useState<AiTool>("summarize");
  const [mode, setMode] = useState<SourceMode>(pages.length > 0 ? "page" : "text");
  const [pageId, setPageId] = useState("");
  const [text, setText] = useState("");
  const [showEmptyWarning, setShowEmptyWarning] = useState(false);

  const [loading, setLoading] = useState(false);
  const [shown, setShown] = useState<ShownResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const requestCounter = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortReason = useRef<"cancel" | "timeout" | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  function clearTimer() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  // Abort anything in flight when leaving the page.
  useEffect(
    () => () => {
      requestCounter.current += 1;
      clearTimer();
      controllerRef.current?.abort();
    },
    [],
  );

  // Move focus to the result heading when a result arrives.
  useEffect(() => {
    if (shown) headingRef.current?.focus();
  }, [shown]);

  const trimmedText = text.trim();
  const canRun = mode === "page" ? pageId !== "" : text.length > 0;

  async function run() {
    let source: AiSource;
    if (mode === "page") {
      if (pageId === "") return;
      source = { kind: "page", pageId };
    } else {
      if (trimmedText.length === 0) {
        setShowEmptyWarning(true);
        return;
      }
      source = { kind: "text", text };
    }
    setShowEmptyWarning(false);

    // Starting a new request makes any earlier one stale.
    clearTimer();
    controllerRef.current?.abort();
    requestCounter.current += 1;
    const requestId = requestCounter.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    abortReason.current = null;

    const requestTool = tool;
    const requestPageId = source.kind === "page" ? source.pageId : null;
    const requestPageTitle = requestPageId ? (pages.find((page) => page.id === requestPageId)?.title ?? null) : null;

    setLoading(true);
    setShown(null);
    setError(null);
    setNotice(null);

    timerRef.current = setTimeout(() => {
      abortReason.current = "timeout";
      controller.abort();
    }, CLIENT_TIMEOUT_MS);

    const response = await runAiTool(requestTool, source, controller.signal);
    if (requestId !== requestCounter.current) return; // stale
    clearTimer();
    setLoading(false);

    if (response.ok) {
      setShown({ requestId, result: response.value, pageId: requestPageId, pageTitle: requestPageTitle });
      return;
    }
    if (response.code === "aborted") {
      if (abortReason.current === "timeout") setError(TIMEOUT_MESSAGE);
      else setNotice("Request cancelled.");
      return;
    }
    setError(response.message);
  }

  function cancel() {
    if (!loading) return;
    abortReason.current = "cancel";
    clearTimer();
    controllerRef.current?.abort();
    requestCounter.current += 1; // ignore the aborted request's response
    setLoading(false);
    setNotice("Request cancelled.");
  }

  return (
    <div className="space-y-6">
      <section className="card space-y-5" aria-label="Ask the AI">
        <div>
          <h2 className="mb-2 text-lg font-semibold text-ink">1. Choose a tool</h2>
          <ToolPicker value={tool} onChange={setTool} disabled={loading} />
        </div>

        <div>
          <h2 className="mb-2 text-lg font-semibold text-ink">2. Choose what to use</h2>
          <SourcePicker
            tool={tool}
            pages={pages}
            mode={mode}
            onModeChange={setMode}
            pageId={pageId}
            onPageIdChange={setPageId}
            text={text}
            onTextChange={(value) => {
              setText(value);
              if (value.trim().length > 0) setShowEmptyWarning(false);
            }}
            showEmptyWarning={showEmptyWarning}
            disabled={loading}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn-primary"
            disabled={!canRun || loading}
            onClick={() => void run()}
          >
            {loading ? "Thinking…" : "Ask the AI"}
          </button>
          {loading ? (
            <button type="button" className="btn-ghost" onClick={cancel}>
              Cancel
            </button>
          ) : null}
        </div>

        <div role="status" aria-live="polite" className="text-sm text-ink-muted">
          {loading ? "The AI is working on your request…" : notice}
        </div>

        {error ? (
          <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
            {error}
          </p>
        ) : null}
      </section>

      {shown ? (
        <section className="card" aria-labelledby="ai-result-heading">
          <h2
            id="ai-result-heading"
            ref={headingRef}
            tabIndex={-1}
            className="mb-3 text-lg font-semibold text-ink focus:outline-none"
          >
            Result: {TOOL_INFO[shown.result.tool].label}
          </h2>
          <ResultView key={shown.requestId} result={shown.result} pageId={shown.pageId} pageTitle={shown.pageTitle} />
        </section>
      ) : null}
    </div>
  );
}

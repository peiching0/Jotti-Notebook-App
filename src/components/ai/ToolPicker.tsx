"use client";

import { useRef, type KeyboardEvent } from "react";
import { AI_TOOLS, type AiTool } from "@/lib/ai/types";

export const TOOL_INFO: Record<AiTool, { label: string; description: string }> = {
  summarize: { label: "Summarize notes", description: "Get the key points of your notes." },
  organize: { label: "Organize notes", description: "Suggest a subject, tags and a clear structure." },
  flashcards: { label: "Make flashcards", description: "Turn your notes into question and answer cards." },
  quiz: { label: "Make a quiz", description: "Practice with multiple-choice questions." },
  reading: { label: "Analyze reading", description: "Pull out arguments, concepts and definitions." },
  explain: { label: "Explain a concept", description: "Get a plain-language explanation." },
};

interface ToolPickerProps {
  value: AiTool;
  onChange: (tool: AiTool) => void;
  disabled?: boolean;
}

export function ToolPicker({ value, onChange, disabled = false }: ToolPickerProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % AI_TOOLS.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + AI_TOOLS.length) % AI_TOOLS.length;
    } else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = AI_TOOLS.length - 1;
    else return;
    event.preventDefault();
    const tool = AI_TOOLS[next];
    onChange(tool);
    refs.current[tool]?.focus();
  }

  return (
    <div role="radiogroup" aria-label="AI tool" className="grid gap-3 sm:grid-cols-2">
      {AI_TOOLS.map((tool, index) => {
        const checked = tool === value;
        return (
          <button
            key={tool}
            ref={(el) => {
              refs.current[tool] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(tool)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`rounded-xl border-2 p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-accent disabled:opacity-60 ${
              checked ? "border-sky-deep bg-sky-soft" : "border-sky-soft bg-white hover:bg-sky-softer"
            }`}
          >
            <span className="block font-semibold text-ink">{TOOL_INFO[tool].label}</span>
            <span className="mt-0.5 block text-sm text-ink-muted">{TOOL_INFO[tool].description}</span>
          </button>
        );
      })}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createFromTemplateAction } from "@/app/templates/actions";
import { listSectionTargets, type NotebookTree } from "@/lib/services/organization/tree";
import type { Template } from "@/lib/services/templates/types";

const ICONS: Record<string, string> = {
  "Lecture Notes": "🎓",
  "Chapter Summaries": "📖",
  "Reading Notes": "🔖",
  "Research Notes": "🔬",
  "Assignment Notes": "📝",
  "Group Project Notes": "👥",
  "Meeting Notes": "🗓️",
  "Revision Notes": "🔁",
  "Exam Preparation Notes": "🎯",
  "AI Reading Analysis": "🤖",
};

const DEFAULT_ICON = "📄";

interface TemplatePickerProps {
  templates: Template[];
  tree: NotebookTree;
}

export function TemplatePicker({ templates, tree }: TemplatePickerProps) {
  const router = useRouter();
  const targets = listSectionTargets(tree);

  const [templateId, setTemplateId] = useState<string | null>(null);
  const [sectionId, setSectionId] = useState<string>(targets[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (targets.length === 0) {
    return (
      <div className="card text-center">
        <h2 className="text-lg font-semibold text-ink">You need a section first</h2>
        <p className="mt-2 text-sm text-ink-muted">
          A template creates a page inside a section. Create a notebook and a section, then come
          back to pick a template.
        </p>
        <Link href="/notes" className="btn-primary mt-4 inline-block">
          Create a section first
        </Link>
      </div>
    );
  }

  const canCreate = templateId !== null && sectionId !== "" && !pending;

  function create() {
    if (templateId === null || sectionId === "") return;
    setError(null);
    startTransition(async () => {
      const result = await createFromTemplateAction(templateId, sectionId);
      if (result.ok) {
        router.push(`/notes/${result.value.id}`);
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="template-choice-heading">
        <h2 id="template-choice-heading" className="mb-3 text-lg font-semibold text-ink">
          Choose a template
        </h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {templates.map((template) => {
            const selected = template.id === templateId;
            return (
              <li key={template.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  disabled={pending}
                  onClick={() => setTemplateId(template.id)}
                  className={`card flex w-full items-center gap-3 text-left transition ${
                    selected ? "ring-2 ring-sky-500" : ""
                  }`}
                >
                  <span aria-hidden="true" className="text-2xl">
                    {ICONS[template.name] ?? DEFAULT_ICON}
                  </span>
                  <span className="font-medium text-ink">{template.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card space-y-3">
        <div>
          <label htmlFor="template-section" className="mb-1 block text-sm font-medium text-ink">
            Create the page in
          </label>
          <select
            id="template-section"
            className="input-field w-full"
            value={sectionId}
            disabled={pending}
            onChange={(event) => setSectionId(event.target.value)}
          >
            {targets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.label}
              </option>
            ))}
          </select>
        </div>

        {error ? (
          <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
            {error}
          </p>
        ) : null}

        <button type="button" className="btn-primary" disabled={!canCreate} onClick={create}>
          {pending ? "Creating…" : "Create page"}
        </button>
      </section>
    </div>
  );
}

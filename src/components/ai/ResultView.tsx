"use client";

import type { ReactNode } from "react";
import type { AiResult } from "@/lib/ai/types";
import { FlashcardsResult } from "./FlashcardsResult";
import { OrganizerResult } from "./OrganizerResult";
import { QuizResultView } from "./QuizResultView";

interface ResultViewProps {
  result: AiResult;
  /** The page the request used, or null when the text was pasted. */
  pageId: string | null;
  pageTitle: string | null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}

function BulletList({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-ink">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

/** Renders a typed AI result. All strings are rendered as text, never as HTML. */
export function ResultView({ result, pageId, pageTitle }: ResultViewProps) {
  switch (result.tool) {
    case "summarize":
      return result.keyPoints.length > 0 ? (
        <ol className="list-decimal space-y-1 pl-5 text-ink">
          {result.keyPoints.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-ink-muted">No key points were returned.</p>
      );

    case "organize":
      return <OrganizerResult result={result} pageId={pageId} />;

    case "flashcards":
      return <FlashcardsResult result={result} pageTitle={pageTitle} />;

    case "quiz":
      return result.questions.length > 0 ? (
        <QuizResultView result={result} />
      ) : (
        <p className="text-sm text-ink-muted">No questions were returned.</p>
      );

    case "reading":
      return (
        <div className="space-y-4">
          {result.arguments.length > 0 ? (
            <Section title="Key arguments">
              <BulletList items={result.arguments} />
            </Section>
          ) : null}
          {result.concepts.length > 0 ? (
            <Section title="Concepts">
              <BulletList items={result.concepts} />
            </Section>
          ) : null}
          {result.definitions.length > 0 ? (
            <Section title="Definitions">
              <dl className="space-y-1 text-ink">
                {result.definitions.map((definition, index) => (
                  <div key={index}>
                    <dt className="inline font-bold">{definition.term}</dt>
                    <dd className="inline">: {definition.meaning}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          ) : null}
          {result.takeaways.length > 0 ? (
            <Section title="Takeaways">
              <BulletList items={result.takeaways} />
            </Section>
          ) : null}
        </div>
      );

    case "explain": {
      const paragraphs = result.explanation
        .split(/\r?\n\s*\r?\n/)
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => paragraph.length > 0);
      return (
        <div className="space-y-3 text-ink">
          {paragraphs.map((paragraph, index) => (
            <p key={index} className="whitespace-pre-line">
              {paragraph}
            </p>
          ))}
        </div>
      );
    }
  }
}

"use client";

import { useState } from "react";
import type { QuizQuestion, QuizResult } from "@/lib/ai/types";

interface QuizResultViewProps {
  result: QuizResult;
}

interface QuestionState {
  picked: number | null;
  /** "checked": the pick was checked; "shown": the answer was revealed without a check. */
  revealed: "none" | "checked" | "shown";
}

const INITIAL: QuestionState = { picked: null, revealed: "none" };

export function QuizResultView({ result }: QuizResultViewProps) {
  const [states, setStates] = useState<QuestionState[]>(() => result.questions.map(() => INITIAL));

  function update(index: number, next: QuestionState) {
    setStates((current) => current.map((state, i) => (i === index ? next : state)));
  }

  const answered = states.filter((state) => state.revealed === "checked").length;
  const correct = states.filter(
    (state, i) => state.revealed === "checked" && state.picked === result.questions[i].answerIndex,
  ).length;

  return (
    <div className="space-y-4">
      <p aria-live="polite" className="text-sm font-semibold text-ink">
        Score: {correct} of {answered} answered correctly
      </p>
      <ol className="space-y-4">
        {result.questions.map((question, index) => (
          <QuestionCard
            key={index}
            number={index + 1}
            question={question}
            state={states[index] ?? INITIAL}
            onChange={(next) => update(index, next)}
          />
        ))}
      </ol>
    </div>
  );
}

interface QuestionCardProps {
  number: number;
  question: QuizQuestion;
  state: QuestionState;
  onChange: (state: QuestionState) => void;
}

function QuestionCard({ number, question, state, onChange }: QuestionCardProps) {
  const revealed = state.revealed !== "none";
  const isCorrect = state.revealed === "checked" && state.picked === question.answerIndex;

  return (
    <li className="rounded-xl bg-sky-softer p-4">
      <p id={`ai-quiz-q-${number}`} className="font-semibold text-ink">
        {number}. {question.question}
      </p>
      <div role="radiogroup" aria-labelledby={`ai-quiz-q-${number}`} className="mt-2 space-y-2">
        {question.choices.map((choice, choiceIndex) => {
          const picked = state.picked === choiceIndex;
          const isAnswer = revealed && choiceIndex === question.answerIndex;
          const wrongPick = state.revealed === "checked" && picked && !isAnswer;
          const tone = isAnswer
            ? "border-emerald-500 bg-emerald-50"
            : wrongPick
              ? "border-rose-400 bg-rose-50"
              : picked
                ? "border-sky-deep bg-sky-soft"
                : "border-sky-soft bg-white hover:bg-sky-softer";
          return (
            <button
              key={choiceIndex}
              type="button"
              role="radio"
              aria-checked={picked}
              disabled={revealed}
              onClick={() => onChange({ picked: choiceIndex, revealed: "none" })}
              className={`flex w-full items-start gap-2 rounded-xl border-2 p-2 text-left text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-accent ${tone}`}
            >
              <span aria-hidden="true">{picked ? "●" : "○"}</span>
              <span>
                {choice}
                {isAnswer ? <span className="ml-2 font-semibold text-emerald-700">(correct answer)</span> : null}
                {wrongPick ? <span className="ml-2 font-semibold text-rose-700">(your pick)</span> : null}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary px-4 py-1.5 text-sm"
          disabled={revealed || state.picked === null}
          onClick={() => onChange({ ...state, revealed: "checked" })}
        >
          Check answer
        </button>
        <button
          type="button"
          className="btn-ghost px-4 py-1.5 text-sm"
          disabled={revealed}
          onClick={() => onChange({ ...state, revealed: "shown" })}
        >
          Show answer
        </button>
      </div>

      {revealed ? (
        <div aria-live="polite" className="mt-3 text-sm">
          {state.revealed === "checked" ? (
            <p className={`font-semibold ${isCorrect ? "text-emerald-700" : "text-rose-700"}`}>
              {isCorrect ? "Correct!" : "Not quite."}
            </p>
          ) : null}
          <p className="mt-1 text-ink">{question.explanation}</p>
        </div>
      ) : null}
    </li>
  );
}

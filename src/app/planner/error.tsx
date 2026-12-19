"use client";

export default function PlannerError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="mx-auto max-w-3xl p-6">
      <div role="alert" className="card mx-auto max-w-xl text-center">
        <h1 className="text-xl font-semibold">The study planner could not be loaded</h1>
        <p className="mt-2 text-sm text-ink-muted">
          Something went wrong while loading your plan. Please try again.
        </p>
        <button type="button" onClick={reset} className="btn-primary mt-4">
          Try again
        </button>
      </div>
    </div>
  );
}

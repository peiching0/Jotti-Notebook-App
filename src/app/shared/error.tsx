"use client";

export default function SharedError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert" className="card mx-auto mt-6 max-w-xl text-center">
      <h1 className="text-xl font-semibold">Shared items could not be loaded</h1>
      <p className="mt-2 text-sm text-ink-muted">
        Something went wrong while loading what has been shared with you. Please try again.
      </p>
      <button type="button" onClick={reset} className="btn-primary mt-4">
        Try again
      </button>
    </div>
  );
}

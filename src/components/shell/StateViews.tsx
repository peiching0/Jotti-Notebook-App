/** Shared loading, error and empty states for card-based pages (R22.5, R22.6, R22.7). */

export function LoadingState({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="card flex items-center gap-3 p-4">
      <span aria-hidden="true" className="h-4 w-4 animate-pulse rounded-full bg-sky-accent" />
      <span className="text-ink-muted">{label}…</span>
    </div>
  );
}

export function ErrorState({
  message = "Something went wrong. Please try again.",
  onRetry,
  children,
}: {
  message?: string;
  onRetry?: () => void;
  /** Extra actions, e.g. a reload link when no retry handler is available. */
  children?: React.ReactNode;
}) {
  return (
    <div role="alert" className="card space-y-3 p-4 text-center">
      <p className="font-semibold text-ink">{message}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="btn-primary">
          Try again
        </button>
      ) : null}
      {children}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="card space-y-2 p-6 text-center">
      <p className="font-semibold text-ink">{title}</p>
      {hint ? <p className="text-sm text-ink-muted">{hint}</p> : null}
      {action}
    </div>
  );
}

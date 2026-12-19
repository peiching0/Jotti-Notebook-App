import { ErrorState } from "@/components/shell/StateViews";

/** Shown when the dashboard fails to load. Never displays any data (R14.11). */
export function DashboardError({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="mx-auto max-w-md p-4">
      <ErrorState message="The dashboard could not be loaded." onRetry={onRetry}>
        {onRetry ? null : (
          <a href="/" className="btn-primary inline-block">
            Reload
          </a>
        )}
      </ErrorState>
    </div>
  );
}

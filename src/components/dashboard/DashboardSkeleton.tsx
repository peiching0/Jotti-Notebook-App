function Block({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-sky-soft ${className}`} />;
}

function CardSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`card space-y-3 ${className}`}>
      <Block className="h-5 w-1/3" />
      <Block className="h-4 w-full" />
      <Block className="h-4 w-5/6" />
      <Block className="h-4 w-2/3" />
    </div>
  );
}

/** Loading placeholder that mirrors the dashboard card layout. */
export function DashboardSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading dashboard"
      className="mx-auto grid max-w-6xl gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <div className="card space-y-3 sm:col-span-2 lg:col-span-3">
        <Block className="h-7 w-1/2" />
        <Block className="h-4 w-2/3" />
        <Block className="h-10 w-32" />
      </div>
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
    </div>
  );
}

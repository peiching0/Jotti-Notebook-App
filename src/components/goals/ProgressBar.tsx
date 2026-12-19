/** Accessible progress indicator for a goal (R20.3). */
export function ProgressBar({
  title,
  progress,
  completed,
}: {
  title: string;
  progress: number;
  completed: boolean;
}) {
  const value = Math.min(100, Math.max(0, Math.round(progress)));
  return (
    <div className="flex items-center gap-3">
      <div
        role="progressbar"
        aria-label={`Progress for ${title}`}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-3 flex-1 overflow-hidden rounded-full bg-sky-soft"
      >
        <div
          className={`h-full rounded-full ${completed ? "bg-emerald-500" : "bg-sky-500"}`}
          style={{ width: `${value}%` }}
        />
      </div>
      <span className="w-12 text-right text-sm font-semibold text-ink">{value}%</span>
    </div>
  );
}

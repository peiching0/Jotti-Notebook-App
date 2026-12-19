export default function PlannerLoading() {
  return (
    <div
      role="status"
      aria-label="Loading planner"
      className="mx-auto max-w-3xl animate-pulse space-y-3 p-6"
    >
      <div className="h-8 w-1/3 rounded-xl bg-sky-soft" />
      <div className="h-10 rounded-xl bg-sky-softer" />
      <div className="h-64 rounded-xl bg-sky-softer" />
      <div className="h-4 w-5/6 rounded bg-sky-softer" />
    </div>
  );
}

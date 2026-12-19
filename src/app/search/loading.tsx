export default function SearchLoading() {
  return (
    <div
      role="status"
      aria-label="Loading search"
      className="mx-auto max-w-2xl animate-pulse space-y-3 p-6"
    >
      <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
      <div className="h-24 rounded-xl bg-sky-softer" />
      <div className="h-10 rounded-xl bg-sky-softer" />
      <div className="h-10 rounded-xl bg-sky-softer" />
    </div>
  );
}

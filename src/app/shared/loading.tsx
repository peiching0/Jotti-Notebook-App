export default function SharedLoading() {
  return (
    <div
      role="status"
      aria-label="Loading shared items"
      className="mx-auto max-w-2xl animate-pulse space-y-3 p-6"
    >
      <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
      <div className="h-12 rounded-xl bg-sky-softer" />
      <div className="h-12 rounded-xl bg-sky-softer" />
      <div className="h-12 rounded-xl bg-sky-softer" />
    </div>
  );
}

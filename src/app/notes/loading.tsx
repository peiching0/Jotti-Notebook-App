export default function NotesLoading() {
  return (
    <div role="status" aria-label="Loading" className="mx-auto max-w-2xl animate-pulse space-y-3">
      <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
      <div className="h-4 rounded bg-sky-softer" />
      <div className="h-4 w-5/6 rounded bg-sky-softer" />
    </div>
  );
}

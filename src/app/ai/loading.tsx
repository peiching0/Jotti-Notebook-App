export default function AiLoading() {
  return (
    <div
      role="status"
      aria-label="Loading the AI study assistant"
      className="mx-auto max-w-3xl animate-pulse space-y-3 p-6"
    >
      <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
      <div className="h-40 rounded-xl bg-sky-softer" />
      <div className="h-32 rounded-xl bg-sky-softer" />
      <div className="h-10 w-40 rounded-xl bg-sky-softer" />
    </div>
  );
}

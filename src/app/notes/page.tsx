import type { Metadata } from "next";

export const metadata: Metadata = { title: "My notes – Jotti" };

export default function NotesHomePage() {
  return (
    <div className="card mx-auto max-w-xl text-center">
      <h1 className="text-xl font-semibold">My notes</h1>
      <p className="mt-2 text-sm text-ink-muted">
        Pick a page from the sidebar, or create a notebook, a section and a page to
        start writing.
      </p>
    </div>
  );
}

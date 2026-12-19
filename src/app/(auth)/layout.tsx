export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <div className="text-center">
        <h1 className="text-3xl font-bold text-sky-deep">Jotti</h1>
        <p className="mt-1 text-ink-muted">Your all-in-one student digital notebook.</p>
      </div>
      <div className="card w-full max-w-md">{children}</div>
    </main>
  );
}

import Link from "next/link";
import { AiAssistant } from "@/components/ai/AiAssistant";
import { getOrganizationService } from "@/lib/services/organization";

export const metadata = { title: "AI study assistant · Jotti" };

export default async function AiPage() {
  const result = await getOrganizationService().listPages("title");
  const pages = result.ok ? result.value.map((page) => ({ id: page.id, title: page.title })) : [];

  return (
    <main className="mx-auto max-w-3xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">AI study assistant</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {result.ok ? null : (
        <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          Your pages could not be loaded; you can still paste text.
        </p>
      )}

      <AiAssistant pages={pages} />
    </main>
  );
}

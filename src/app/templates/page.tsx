import Link from "next/link";
import { TemplatePicker } from "@/components/templates/TemplatePicker";
import { getOrganizationService } from "@/lib/services/organization";
import { getTemplateService } from "@/lib/services/templates";

export const metadata = { title: "Templates · Jotti" };

export default async function TemplatesPage() {
  const [templates, tree] = await Promise.all([
    getTemplateService().listTemplates(),
    getOrganizationService().loadTree(),
  ]);

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Templates</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {templates.ok && tree.ok ? (
        <TemplatePicker templates={templates.value} tree={tree.value} />
      ) : (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">The templates could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/templates" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      )}
    </main>
  );
}

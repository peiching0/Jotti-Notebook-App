import Link from "next/link";
import { ReminderManager } from "@/components/reminders/ReminderManager";
import { getReminderService } from "@/lib/services/reminders";

export const metadata = { title: "Reminders · Jotti" };

export default async function RemindersPage() {
  const service = getReminderService();
  const [reminders, targets] = await Promise.all([service.list(), service.listTargets()]);

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Reminders</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {reminders.ok && targets.ok ? (
        <ReminderManager initialReminders={reminders.value} initialTargets={targets.value} />
      ) : (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Your reminders could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/reminders" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      )}
    </main>
  );
}

import Link from "next/link";
import { NotificationList } from "@/components/notifications/NotificationList";
import { getNotificationService } from "@/lib/services/notifications";

export const metadata = { title: "Notifications · Jotti" };

export default async function NotificationsPage() {
  const result = await getNotificationService().list();

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Notifications</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>

      {result.ok ? (
        <NotificationList initialNotifications={result.value} />
      ) : (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Your notifications could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/notifications" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      )}
    </main>
  );
}

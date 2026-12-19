import Link from "next/link";
import { getNotificationService } from "@/lib/services/notifications";
import { describeUnread } from "@/lib/services/notifications/service";

/** Link to /notifications with an unread-count badge. A server component: no client JS needed. */
export async function NotificationBell() {
  let count = 0;
  try {
    const result = await getNotificationService().unreadCount();
    if (result.ok) count = result.value;
  } catch {
    count = 0;
  }

  return (
    <Link
      href="/notifications"
      aria-label={count > 0 ? describeUnread(count) : "Notifications"}
      className="btn-ghost relative px-3 py-1 text-sm"
    >
      <span aria-hidden="true">🔔 </span>
      Notifications
      {count > 0 ? (
        <span
          aria-hidden="true"
          className="absolute -right-1 -top-1 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-rose-600 px-1 text-xs font-bold text-white"
        >
          {count > 9 ? "9+" : count}
        </span>
      ) : null}
    </Link>
  );
}

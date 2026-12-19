import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarView } from "@/components/calendar/CalendarView";
import { monthKey, parseMonth, type MonthRef } from "@/components/calendar/month";
import { getCalendarService } from "@/lib/services/calendar";
import { parseInstant } from "@/lib/services/calendar/service";

type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * The server does not know the student's time zone. The client sends the
 * local month's boundaries as `from`/`to` instants; when they are missing or
 * invalid this falls back to the current month in UTC, and the client then
 * re-requests with its own boundaries if they differ.
 */
function resolveView(searchParams: SearchParams): {
  month: MonthRef;
  from: string;
  to: string;
} {
  const now = new Date();
  const month: MonthRef = parseMonth(first(searchParams.month) ?? "") ?? {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth(),
  };

  const from = parseInstant(first(searchParams.from));
  const to = parseInstant(first(searchParams.to));
  if (from && to && from.getTime() <= to.getTime()) {
    return { month, from: from.toISOString(), to: to.toISOString() };
  }

  return {
    month,
    from: new Date(Date.UTC(month.year, month.month, 1)).toISOString(),
    to: new Date(Date.UTC(month.year, month.month + 1, 1) - 1).toISOString(),
  };
}

export default async function CalendarPage({ searchParams }: { searchParams: SearchParams }) {
  const { month, from, to } = resolveView(searchParams);
  const result = await getCalendarService().listInRange({ from, to });

  if (!result.ok && result.error.code === "not_authorized") redirect("/sign-in");

  return (
    <main className="mx-auto max-w-3xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-sky-deep">Calendar</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          Back to home
        </Link>
      </header>

      {result.ok ? (
        <CalendarView events={result.value} month={monthKey(month)} from={from} to={to} />
      ) : (
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Your events could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/calendar" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      )}
    </main>
  );
}

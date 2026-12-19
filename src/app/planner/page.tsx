import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { CountdownPanel } from "@/components/planner/CountdownPanel";
import { LocalDateRedirect } from "@/components/planner/LocalDateRedirect";
import { PlannerView } from "@/components/planner/PlannerView";
import { err, ok, type Result } from "@/lib/core/result";
import { isPlainDate } from "@/lib/planner/dates";
import {
  isPlannerView,
  type CalendarDay,
  type DateRange,
  type PlannerView as PlannerViewKind,
  type ProgressCounts,
  type StudyPlanItem,
} from "@/lib/planner/types";
import { getPlannerService } from "@/lib/services/planner";
import type { PlannerService } from "@/lib/services/planner/service";
import { getSubjectService } from "@/lib/services/subjects";

export const metadata = { title: "Study planner · Jotti" };

type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

interface Period {
  range: DateRange;
  items: StudyPlanItem[];
  progress: ProgressCounts | null;
  days: CalendarDay[] | null;
}

async function loadPeriod(
  service: PlannerService,
  view: PlannerViewKind,
  date: string,
  today: string
): Promise<Result<Period>> {
  if (view === "calendar") {
    const result = await service.calendarView(date, today);
    if (!result.ok) return result;
    return ok({
      range: result.value.range,
      items: result.value.days.flatMap((day) => day.items),
      progress: null,
      days: result.value.days,
    });
  }
  const result = await (view === "day" ? service.dayView(date) : service.weekView(date));
  if (!result.ok) return result;
  return ok({
    range: result.value.range,
    items: result.value.items,
    progress: result.value.progress,
    days: null,
  });
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-3xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Study planner</h1>
        <Link href="/" className="btn-ghost px-3 py-1 text-sm">
          ← Back to home
        </Link>
      </header>
      {children}
    </main>
  );
}

export default async function PlannerPage({ searchParams }: { searchParams: SearchParams }) {
  const rawView = first(searchParams.view);
  const view: PlannerViewKind = isPlannerView(rawView) ? rawView : "week";
  const rawDate = first(searchParams.date);
  const rawToday = first(searchParams.today);
  const date = isPlainDate(rawDate) ? rawDate : undefined;
  const today = isPlainDate(rawToday) ? rawToday : undefined;

  // The server does not know the student's time zone, so the browser supplies
  // its local date and the page reloads with it.
  if (!date || !today) {
    return (
      <Shell>
        <LocalDateRedirect view={view} date={date} />
      </Shell>
    );
  }

  const service = getPlannerService();
  let period: Result<Period>;
  let countdowns: Awaited<ReturnType<PlannerService["listCountdowns"]>>;
  try {
    [period, countdowns] = await Promise.all([
      loadPeriod(service, view, date, today),
      service.listCountdowns(today),
    ]);
  } catch {
    // Dates at the edge of the supported range cannot be laid out.
    period = err("service_unavailable", "The planner could not be loaded.");
    countdowns = err("service_unavailable", "The planner could not be loaded.");
  }

  if (
    (!period.ok && period.error.code === "not_authorized") ||
    (!countdowns.ok && countdowns.error.code === "not_authorized")
  ) {
    redirect("/sign-in");
  }

  if (!period.ok || !countdowns.ok) {
    return (
      <Shell>
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">Your study plan could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href="/planner" className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      </Shell>
    );
  }

  const subjectsResult = await getSubjectService().list();
  const subjects = subjectsResult.ok
    ? subjectsResult.value.map(({ id, name, color }) => ({ id, name, color }))
    : [];

  return (
    <Shell>
      <PlannerView
        view={view}
        date={date}
        today={today}
        range={period.value.range}
        items={period.value.items}
        progress={period.value.progress}
        days={period.value.days}
        subjects={subjects}
      />
      <CountdownPanel countdowns={countdowns.value} today={today} />
    </Shell>
  );
}

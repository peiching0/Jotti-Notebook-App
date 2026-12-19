import type { ReactNode } from "react";
import Link from "next/link";
import { LocalTime } from "@/components/reminders/LocalTime";
import type {
  DailyGoal,
  DashboardData,
  ProgressCounts,
  RecentPage,
  StudyProgress,
  TodayPlanItem,
  UpcomingItem,
} from "@/lib/dashboard/types";
import { QuickCreateNote } from "./QuickCreateNote";

const QUICK_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/notes", label: "Notes" },
  { href: "/tasks", label: "Tasks" },
  { href: "/calendar", label: "Calendar" },
  { href: "/planner", label: "Planner" },
  { href: "/goals", label: "Goals" },
  { href: "/flashcards", label: "Flashcards" },
  { href: "/subjects", label: "Subjects" },
  { href: "/tags", label: "Tags" },
  { href: "/search", label: "Search" },
  { href: "/ai", label: "AI assistant" },
  { href: "/reminders", label: "Reminders" },
  { href: "/shared", label: "Shared" },
  { href: "/templates", label: "Templates" },
  { href: "/settings", label: "Settings" },
];

const dateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Formats a YYYY-MM-DD string as "Mar 10, 2027" without shifting by the viewer's time zone. */
function formatDueDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date);
}

function Card({
  title,
  className = "",
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`}>
      <h2 className="text-lg font-semibold text-sky-deep">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Bar({ label, value, done }: { label: string; value: number; done: boolean }) {
  const pct = Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-3 w-full overflow-hidden rounded-full bg-sky-soft"
    >
      <div
        className={`h-full rounded-full ${done ? "bg-emerald-500" : "bg-sky-500"}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function ProgressRow({ label, counts }: { label: string; counts: ProgressCounts }) {
  const pct = counts.total > 0 ? (counts.completed / counts.total) * 100 : 0;
  return (
    <li>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-ink">{label}</span>
        <span className="text-ink-muted">
          {counts.completed} of {counts.total} done
        </span>
      </div>
      <div className="mt-1">
        <Bar
          label={`${label}: ${counts.completed} of ${counts.total} done`}
          value={pct}
          done={counts.total > 0 && counts.completed >= counts.total}
        />
      </div>
    </li>
  );
}

function StudyProgressCard({ progress }: { progress: StudyProgress }) {
  const nothing =
    progress.tasks.total === 0 && progress.goals.total === 0 && progress.planItems.total === 0;
  return (
    <Card title="Study progress">
      {nothing ? (
        <p className="text-sm text-ink-muted">Nothing to track yet</p>
      ) : (
        <>
          <ul className="space-y-3">
            <ProgressRow label="Tasks" counts={progress.tasks} />
            <ProgressRow label="Goals" counts={progress.goals} />
            <ProgressRow label="Study plan" counts={progress.planItems} />
          </ul>
          {progress.overallPercent !== null ? (
            <p className="mt-4 text-sm font-semibold text-ink">
              Overall: {progress.overallPercent}% complete
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

function UpcomingRow({ item }: { item: UpcomingItem }) {
  const isTask = item.type === "task";
  const struck = isTask && item.completed;
  return (
    <li>
      <Link
        href={isTask ? "/tasks" : "/calendar"}
        className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg p-1 hover:bg-sky-soft"
      >
        <span className="rounded-full bg-sky-soft px-2 py-0.5 text-xs font-semibold text-sky-deep">
          {isTask ? "Task" : "Event"}
        </span>
        <span className={`font-medium text-ink ${struck ? "line-through" : ""}`}>
          {struck ? <span aria-hidden="true">✓ </span> : null}
          {item.title}
          {struck ? <span className="sr-only"> (completed)</span> : null}
        </span>
        <span className="text-sm text-ink-muted">
          {isTask ? <time dateTime={item.when}>{formatDueDate(item.when)}</time> : <LocalTime iso={item.when} />}
        </span>
      </Link>
    </li>
  );
}

function UpcomingCard({ items }: { items: UpcomingItem[] }) {
  return (
    <Card title="Upcoming deadlines" className="sm:col-span-2 lg:col-span-1">
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">No upcoming deadlines</p>
      ) : (
        <ul className="space-y-1">
          {items.map((item) => (
            <UpcomingRow key={`${item.type}-${item.id}`} item={item} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecentCard({ pages }: { pages: RecentPage[] }) {
  return (
    <Card title="Recently edited notes">
      {pages.length === 0 ? (
        <p className="text-sm text-ink-muted">No notes yet</p>
      ) : (
        <ul className="space-y-2">
          {pages.map((page) => (
            <li key={page.id}>
              <Link href={`/notes/${page.id}`} className="font-medium text-sky-deep hover:underline">
                {page.title}
              </Link>
              <p className="text-xs text-ink-muted">
                edited <LocalTime iso={page.lastEditedAt} />
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PlanRow({ item }: { item: TodayPlanItem }) {
  return (
    <li className="flex items-start gap-2">
      <span aria-hidden="true" className="mt-0.5 text-ink-muted">
        {item.completed ? "☑" : "☐"}
      </span>
      <span className={`text-ink ${item.completed ? "line-through" : ""}`}>
        {item.title}
        <span className="sr-only">{item.completed ? " (done)" : " (not done)"}</span>
      </span>
    </li>
  );
}

function GoalRow({ goal }: { goal: DailyGoal }) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-ink">{goal.title}</span>
        <span className="text-ink-muted">{Math.round(goal.progress)}%</span>
      </div>
      <div className="mt-1">
        <Bar label={`Progress for ${goal.title}`} value={goal.progress} done={false} />
      </div>
    </li>
  );
}

function DailyGoalsCard({ goals, plan }: { goals: DailyGoal[]; plan: TodayPlanItem[] }) {
  const empty = goals.length === 0 && plan.length === 0;
  return (
    <Card title="Daily goals">
      {empty ? (
        <p className="text-sm text-ink-muted">No goals for today</p>
      ) : (
        <div className="space-y-4">
          {plan.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold text-ink">Today&apos;s plan</h3>
              <ul className="mt-2 space-y-1">
                {plan.map((item) => (
                  <PlanRow key={item.id} item={item} />
                ))}
              </ul>
            </div>
          ) : null}
          {goals.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold text-ink">Goals in progress</h3>
              <ul className="mt-2 space-y-3">
                {goals.map((goal) => (
                  <GoalRow key={goal.id} goal={goal} />
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Link href="/goals" className="btn-ghost">
          Manage goals
        </Link>
        <Link href="/planner" className="btn-ghost">
          Open planner
        </Link>
      </div>
    </Card>
  );
}

function StatTile({ href, label, value }: { href: string; label: string; value: number }) {
  return (
    <Link href={href} className="rounded-xl bg-sky-soft p-4 text-center hover:underline">
      <span className="block text-3xl font-bold text-sky-deep">{value}</span>
      <span className="block text-sm font-medium text-ink">{label}</span>
    </Link>
  );
}

/** Student dashboard: welcome, counts, progress, deadlines, recent notes, goals and quick links (R14, R22.3). */
export function DashboardView({ data }: { data: DashboardData }) {
  return (
    <div className="mx-auto grid max-w-6xl gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
      {data.isEmpty ? (
        <section className="card border-2 border-sky-500 sm:col-span-2 lg:col-span-3">
          <h2 className="text-xl font-bold text-sky-deep">Start your notebook</h2>
          <p className="mt-2 text-ink">{data.motivationalMessage}</p>
          <div className="mt-4">
            <QuickCreateNote variant="primary" />
          </div>
        </section>
      ) : null}

      <section className="card sm:col-span-2 lg:col-span-3">
        <h1 className="text-2xl font-bold text-sky-deep">Welcome back, {data.displayName}</h1>
        {data.isEmpty ? null : <p className="mt-2 text-ink-muted">{data.motivationalMessage}</p>}
        {data.isEmpty ? null : (
          <div className="mt-4">
            <QuickCreateNote variant="primary" />
          </div>
        )}
      </section>

      <Card title="Overview">
        <div className="grid grid-cols-2 gap-3">
          <StatTile href="/notes" label="Notes" value={data.pageCount} />
          <StatTile href="/subjects" label="Subjects" value={data.subjectCount} />
        </div>
      </Card>

      <StudyProgressCard progress={data.progress} />
      <UpcomingCard items={data.upcoming} />
      <RecentCard pages={data.recentPages} />
      <DailyGoalsCard goals={data.dailyGoals} plan={data.todayPlan} />

      <Card title="Jump to">
        <ul className="flex flex-wrap gap-2">
          {QUICK_LINKS.map((link) => (
            <li key={link.href}>
              <Link href={link.href} className="btn-ghost">
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

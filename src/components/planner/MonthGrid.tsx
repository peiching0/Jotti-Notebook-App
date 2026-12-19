import { addDays, weekRange } from "@/lib/planner/dates";
import type { CalendarDay, DateRange } from "@/lib/planner/types";
import { countdownShort, formatDate, formatMonth } from "./shared";

const MAX_TITLES_PER_DAY = 3;

const WEEKDAYS = [
  { long: "Monday", short: "Mon", narrow: "M" },
  { long: "Tuesday", short: "Tue", narrow: "T" },
  { long: "Wednesday", short: "Wed", narrow: "W" },
  { long: "Thursday", short: "Thu", narrow: "T" },
  { long: "Friday", short: "Fri", narrow: "F" },
  { long: "Saturday", short: "Sat", narrow: "S" },
  { long: "Sunday", short: "Sun", narrow: "S" },
] as const;

interface Cell {
  date: string;
  inMonth: boolean;
  day: CalendarDay | undefined;
}

/** Monday-first weeks covering the month, with days outside it included. */
function buildWeeks(range: DateRange, days: CalendarDay[]): Cell[][] {
  const byDate = new Map(days.map((day) => [day.date, day]));
  const start = weekRange(range.from).from;
  const end = weekRange(range.to).to;
  const weeks: Cell[][] = [];
  for (let weekStart = start; weekStart <= end; weekStart = addDays(weekStart, 7)) {
    const week: Cell[] = [];
    for (let offset = 0; offset < 7; offset++) {
      const date = addDays(weekStart, offset);
      week.push({
        date,
        inMonth: date >= range.from && date <= range.to,
        day: byDate.get(date),
      });
    }
    weeks.push(week);
  }
  return weeks;
}

export function MonthGrid({
  range,
  days,
  today,
}: {
  range: DateRange;
  days: CalendarDay[];
  today: string;
}) {
  const weeks = buildWeeks(range, days);

  return (
    <table className="w-full table-fixed border-collapse text-left">
      <caption className="sr-only">Study plan for {formatMonth(range.from)}</caption>
      <thead>
        <tr>
          {WEEKDAYS.map((weekday) => (
            <th
              key={weekday.long}
              scope="col"
              abbr={weekday.long}
              className="px-0.5 py-1 text-center text-xs font-semibold text-ink-muted"
            >
              <span className="sr-only">{weekday.long}</span>
              <span aria-hidden="true" className="sm:hidden">
                {weekday.narrow}
              </span>
              <span aria-hidden="true" className="hidden sm:inline">
                {weekday.short}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week[0].date}>
            {week.map((cell) => {
              const items = cell.day?.items ?? [];
              const deadlines = cell.day?.deadlines ?? [];
              const countdowns = cell.day?.countdowns ?? [];
              const isToday = cell.date === today;
              const hidden = items.length - MAX_TITLES_PER_DAY;
              return (
                <td
                  key={cell.date}
                  aria-current={isToday ? "date" : undefined}
                  className={`h-16 overflow-hidden border border-sky-soft p-0.5 align-top sm:h-28 sm:p-1 ${
                    cell.inMonth ? "bg-white" : "bg-sky-softer"
                  }`}
                >
                  <div className={cell.inMonth ? "" : "opacity-40"}>
                    <span
                      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold ${
                        isToday ? "bg-sky-deep text-white" : "text-ink"
                      }`}
                    >
                      <span className="sr-only">{formatDate(cell.date, { weekday: "long", month: "long" })} </span>
                      {Number(cell.date.slice(8, 10))}
                    </span>

                    {items.length + deadlines.length + countdowns.length > 0 ? (
                      <ul className="mt-0.5 flex flex-wrap gap-0.5 sm:block sm:space-y-0.5">
                        {countdowns.map((countdown) => (
                          <li key={`c-${countdown.id}`} className="min-w-0">
                            <span
                              aria-hidden="true"
                              className="block h-1.5 w-1.5 rounded-full bg-rose-500 sm:hidden"
                            />
                            <span
                              title={`${countdown.label}: ${countdownShort(countdown.daysRemaining)}`}
                              className="sr-only sm:not-sr-only sm:block sm:truncate sm:rounded sm:bg-rose-100 sm:px-1 sm:text-xs sm:font-semibold sm:text-rose-700"
                            >
                              Exam: {countdown.label} · {countdownShort(countdown.daysRemaining)}
                            </span>
                          </li>
                        ))}
                        {deadlines.map((deadline) => (
                          <li key={`d-${deadline.id}`} className="min-w-0">
                            <span
                              aria-hidden="true"
                              className="block h-1.5 w-1.5 rounded-sm bg-amber-500 sm:hidden"
                            />
                            <span
                              title={deadline.title}
                              className="sr-only sm:not-sr-only sm:block sm:truncate sm:rounded sm:border sm:border-amber-300 sm:bg-amber-100 sm:px-1 sm:text-xs sm:text-amber-800"
                            >
                              Due: {deadline.title}
                            </span>
                          </li>
                        ))}
                        {items.map((item, index) => (
                          <li
                            key={`i-${item.id}`}
                            className={`min-w-0 ${index >= MAX_TITLES_PER_DAY ? "sm:hidden" : ""}`}
                          >
                            <span
                              aria-hidden="true"
                              className="block h-1.5 w-1.5 rounded-full bg-sky-deep sm:hidden"
                            />
                            <span
                              title={item.title}
                              className={`sr-only sm:not-sr-only sm:block sm:truncate sm:rounded sm:bg-sky-soft sm:px-1 sm:text-xs ${
                                item.completed ? "sm:line-through sm:opacity-60" : ""
                              }`}
                            >
                              {item.title}
                            </span>
                          </li>
                        ))}
                        {hidden > 0 ? (
                          <li className="hidden px-1 text-xs text-ink-muted sm:block">
                            +{hidden} more
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

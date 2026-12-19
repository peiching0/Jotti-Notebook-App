"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { PlannerView } from "@/lib/planner/types";
import { localToday, plannerHref } from "./shared";

/**
 * The server does not know the student's time zone. This computes the
 * student's local date and reloads the planner with it.
 */
export function LocalDateRedirect({
  view,
  date,
}: {
  view: PlannerView;
  /** A valid date already in the URL, kept when present. */
  date?: string;
}) {
  const router = useRouter();

  useEffect(() => {
    const today = localToday();
    router.replace(plannerHref(view, date ?? today, today));
  }, [router, view, date]);

  return (
    <div role="status" aria-label="Loading planner" className="animate-pulse space-y-3">
      <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
      <div className="h-10 rounded-xl bg-sky-softer" />
      <div className="h-64 rounded-xl bg-sky-softer" />
    </div>
  );
}

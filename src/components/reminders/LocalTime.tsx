"use client";

import { formatLocal, formatLocalLong } from "./format";
import { useMounted } from "./useMounted";

/** Renders an ISO instant in the browser's local time zone (full date and zone name on hover). */
export function LocalTime({ iso, className }: { iso: string; className?: string }) {
  const mounted = useMounted();
  return (
    <time
      dateTime={iso}
      title={mounted ? formatLocalLong(iso) : undefined}
      className={className}
    >
      {mounted ? formatLocal(iso) : "\u00a0"}
    </time>
  );
}

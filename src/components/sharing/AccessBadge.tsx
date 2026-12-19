import type { AccessLevel } from "@/lib/services/sharing/types";

const LABELS: Record<AccessLevel | "owner", string> = {
  view: "View only",
  edit: "Can edit",
  owner: "Owner",
};

/** Small pill naming the caller's access level. Server- and client-safe. */
export function AccessBadge({ level }: { level: AccessLevel | "owner" }) {
  return (
    <span className="inline-block rounded-pill bg-sky-soft px-2 py-0.5 text-xs font-semibold text-ink">
      {LABELS[level]}
    </span>
  );
}

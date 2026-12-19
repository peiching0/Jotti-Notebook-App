"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getSharingService } from "@/lib/services/sharing";
import {
  isAccessLevel,
  isShareItemType,
  type Recipient,
  type ShareGrant,
  type SharingActionResult,
} from "@/lib/services/sharing/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

/** Recipients see shared items on /shared, so it refreshes after a change. */
function refresh(): void {
  revalidatePath("/shared");
}

function finish<T>(result: Result<T>, changed: boolean): SharingActionResult<T> {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  if (changed) refresh();
  return { ok: true, value: result.value };
}

/** Arguments come from the browser, so their types are re-checked here. */
export async function shareAction(input: {
  itemType: string;
  itemId: string;
  recipientEmail: string;
  level: string;
}): Promise<SharingActionResult<ShareGrant>> {
  if (
    typeof input !== "object" ||
    input === null ||
    !isShareItemType(input.itemType) ||
    typeof input.itemId !== "string" ||
    typeof input.recipientEmail !== "string" ||
    !isAccessLevel(input.level)
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getSharingService().share({
      itemType: input.itemType,
      itemId: input.itemId,
      recipientEmail: input.recipientEmail,
      level: input.level,
    }),
    true
  );
}

export async function listRecipientsAction(
  itemType: string,
  itemId: string
): Promise<SharingActionResult<Recipient[]>> {
  if (!isShareItemType(itemType) || typeof itemId !== "string") return INVALID_REQUEST;
  return finish(await getSharingService().listRecipients(itemType, itemId), false);
}

export async function revokeShareAction(shareId: string): Promise<SharingActionResult<null>> {
  if (typeof shareId !== "string") return INVALID_REQUEST;
  return finish(await getSharingService().revoke(shareId), true);
}

export async function updateShareLevelAction(
  shareId: string,
  level: string
): Promise<SharingActionResult<null>> {
  if (typeof shareId !== "string" || !isAccessLevel(level)) return INVALID_REQUEST;
  return finish(await getSharingService().updateLevel(shareId, level), true);
}

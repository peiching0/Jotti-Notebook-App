"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getTagService } from "@/lib/services/tags";
import { isTargetType, type Tag, type TagActionResult } from "@/lib/services/tags/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

/** Tags show up on the tag pages and beside notes, so both refresh. */
function refresh(): void {
  revalidatePath("/tags");
  revalidatePath("/notes", "layout");
}

function finish<T>(result: Result<T>): TagActionResult<T> {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  refresh();
  return { ok: true, value: result.value };
}

function finishEmpty(result: Result<null>): TagActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  refresh();
  return { ok: true, value: undefined };
}

/** Arguments come from the browser, so their types are re-checked here. */
export async function createTagAction(name: string): Promise<TagActionResult<Tag>> {
  if (typeof name !== "string") return INVALID_REQUEST;
  return finish(await getTagService().createTag(name));
}

export async function associateTagAction(
  tagId: string,
  targetType: string,
  targetId: string
): Promise<TagActionResult> {
  if (typeof tagId !== "string" || !isTargetType(targetType) || typeof targetId !== "string") {
    return INVALID_REQUEST;
  }
  return finishEmpty(await getTagService().associate(tagId, targetType, targetId));
}

export async function removeTagAction(
  tagId: string,
  targetType: string,
  targetId: string
): Promise<TagActionResult> {
  if (typeof tagId !== "string" || !isTargetType(targetType) || typeof targetId !== "string") {
    return INVALID_REQUEST;
  }
  return finishEmpty(await getTagService().removeAssociation(tagId, targetType, targetId));
}

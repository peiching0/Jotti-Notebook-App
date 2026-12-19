"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getSubjectService } from "@/lib/services/subjects";
import type { Subject, SubjectActionResult } from "@/lib/services/subjects/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

/** Subjects show up on the subject pages and beside notes, so both refresh. */
function refresh(): void {
  revalidatePath("/subjects");
  revalidatePath("/notes", "layout");
}

function finish<T>(result: Result<T>): SubjectActionResult<T> {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  refresh();
  return { ok: true, value: result.value };
}

function finishEmpty(result: Result<null>): SubjectActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  refresh();
  return { ok: true };
}

/** An optional text field: absent, or a string. Anything else is rejected. */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** Arguments come from the browser, so their types are re-checked here. */
export async function createSubjectAction(input: {
  name: string;
  color?: string;
  description?: string;
}): Promise<SubjectActionResult<Subject>> {
  if (
    typeof input !== "object" ||
    input === null ||
    typeof input.name !== "string" ||
    !isOptionalString(input.color) ||
    !isOptionalString(input.description)
  ) {
    return INVALID_REQUEST;
  }
  const { name, color, description } = input;
  return finish(await getSubjectService().create({ name, color, description }));
}

export async function editSubjectAction(
  subjectId: string,
  patch: { name?: string; color?: string; description?: string }
): Promise<SubjectActionResult<Subject>> {
  if (
    typeof subjectId !== "string" ||
    typeof patch !== "object" ||
    patch === null ||
    !isOptionalString(patch.name) ||
    !isOptionalString(patch.color) ||
    !isOptionalString(patch.description)
  ) {
    return INVALID_REQUEST;
  }
  const { name, color, description } = patch;
  return finish(await getSubjectService().edit(subjectId, { name, color, description }));
}

export async function removeSubjectAction(subjectId: string): Promise<SubjectActionResult> {
  if (typeof subjectId !== "string") return INVALID_REQUEST;
  return finishEmpty(await getSubjectService().remove(subjectId));
}

export async function assignPageSubjectAction(
  pageId: string,
  subjectId: string | null
): Promise<SubjectActionResult> {
  if (typeof pageId !== "string" || (subjectId !== null && typeof subjectId !== "string")) {
    return INVALID_REQUEST;
  }
  return finishEmpty(await getSubjectService().assignPage(pageId, subjectId));
}

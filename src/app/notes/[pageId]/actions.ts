"use server";

import { revalidatePath } from "next/cache";
import type { ErrorCode, Result } from "@/lib/core/result";
import { getEditorService } from "@/lib/services/editor";

export type ActionFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
  field?: string;
};

export type SaveResult =
  | { ok: true; version: number; lastEditedAt: string }
  | ActionFailure;

export type DetailsResult =
  | { ok: true; title: string; description: string }
  | ActionFailure;

export type FlagResult = { ok: true; value: boolean } | ActionFailure;

function failure<T>(result: Result<T>): ActionFailure {
  if (result.ok) throw new Error("failure() called with a successful result");
  const { code, message, field } = result.error;
  return { ok: false, code, message, field };
}

const INVALID_REQUEST: ActionFailure = {
  ok: false,
  code: "validation",
  message: "That request wasn't valid.",
};

// Arguments come from the browser, so their types are re-checked here.

export async function saveContentAction(
  pageId: string,
  content: unknown,
  expectedVersion: number
): Promise<SaveResult> {
  if (typeof pageId !== "string" || !Number.isInteger(expectedVersion)) {
    return INVALID_REQUEST;
  }
  const result = await getEditorService().saveContent(pageId, content, expectedVersion);
  if (!result.ok) return failure(result);
  return {
    ok: true,
    version: result.value.version,
    lastEditedAt: result.value.lastEditedAt,
  };
}

export async function updateDetailsAction(
  pageId: string,
  input: { title?: string; description?: string }
): Promise<DetailsResult> {
  if (typeof pageId !== "string" || typeof input !== "object" || input === null) {
    return INVALID_REQUEST;
  }
  const { title, description } = input;
  if (
    (title !== undefined && typeof title !== "string") ||
    (description !== undefined && typeof description !== "string")
  ) {
    return INVALID_REQUEST;
  }
  const result = await getEditorService().updateDetails(pageId, { title, description });
  if (!result.ok) return failure(result);
  // The title appears in the sidebar tree.
  revalidatePath("/notes", "layout");
  return { ok: true, ...result.value };
}

export type LoadResult =
  | { ok: true; doc: unknown; version: number }
  | ActionFailure;

/** Current server content and version, for refreshing and conflict choices. */
export async function loadPageAction(pageId: string): Promise<LoadResult> {
  if (typeof pageId !== "string") return INVALID_REQUEST;
  const result = await getEditorService().loadContent(pageId);
  if (!result.ok) return failure(result);
  return { ok: true, doc: result.value.doc, version: result.value.version };
}

export type CopyResult = { ok: true; title: string } | ActionFailure;

/** Keep a conflicting local version as a separate page (R9.7). */
export async function createConflictCopyAction(
  pageId: string,
  content: unknown
): Promise<CopyResult> {
  if (typeof pageId !== "string") return INVALID_REQUEST;
  const result = await getEditorService().createConflictCopy(pageId, content);
  if (!result.ok) return failure(result);
  // The copy is a new page in the sidebar tree.
  revalidatePath("/notes", "layout");
  return { ok: true, title: result.value.title };
}

export async function setPinnedAction(pageId: string, pinned: boolean): Promise<FlagResult> {
  if (typeof pageId !== "string") return INVALID_REQUEST;
  const result = await getEditorService().setPinned(pageId, pinned);
  return result.ok ? { ok: true, value: result.value } : failure(result);
}

export async function setFavoriteAction(
  pageId: string,
  favorite: boolean
): Promise<FlagResult> {
  if (typeof pageId !== "string") return INVALID_REQUEST;
  const result = await getEditorService().setFavorite(pageId, favorite);
  return result.ok ? { ok: true, value: result.value } : failure(result);
}

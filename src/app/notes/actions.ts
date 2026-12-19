"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getOrganizationService } from "@/lib/services/organization";
import { isItemKind, type ItemKind } from "@/lib/services/organization/tree";

/** What the sidebar needs back from a mutation. */
export type ActionResult =
  | { ok: true; id?: string }
  | { ok: false; message: string; field?: string };

function finish<T>(result: Result<T>, idOf?: (value: T) => string): ActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  // The notes layout holds the tree, so re-render it.
  revalidatePath("/notes", "layout");
  return { ok: true, id: idOf ? idOf(result.value) : undefined };
}

const INVALID_REQUEST: ActionResult = {
  ok: false,
  message: "That request wasn't valid.",
};

// Arguments come from the browser, so they are re-checked here.

export async function createItemAction(
  kind: ItemKind,
  parentId: string | null,
  name: string
): Promise<ActionResult> {
  if (!isItemKind(kind) || typeof name !== "string") return INVALID_REQUEST;
  const result = await getOrganizationService().create(
    kind,
    name,
    typeof parentId === "string" ? parentId : null
  );
  return finish(result, (value) => value.id);
}

export async function renameItemAction(
  kind: ItemKind,
  id: string,
  name: string
): Promise<ActionResult> {
  if (!isItemKind(kind) || typeof id !== "string" || typeof name !== "string") {
    return INVALID_REQUEST;
  }
  return finish(await getOrganizationService().rename(kind, id, name));
}

export async function deleteItemAction(
  kind: ItemKind,
  id: string
): Promise<ActionResult> {
  if (!isItemKind(kind) || typeof id !== "string") return INVALID_REQUEST;
  return finish(await getOrganizationService().remove(kind, id));
}

export async function movePageAction(
  pageId: string,
  sectionId: string
): Promise<ActionResult> {
  if (typeof pageId !== "string" || typeof sectionId !== "string") {
    return INVALID_REQUEST;
  }
  return finish(await getOrganizationService().movePage(pageId, sectionId));
}

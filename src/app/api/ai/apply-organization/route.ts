import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import type { ApplyOrganizationRequest } from "@/lib/ai/types";
import type { AppError } from "@/lib/core/result";
import { getApplyService } from "@/lib/services/ai";
import { isRecord, jsonError, readJsonBody } from "@/lib/services/ai/http";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;
const MAX_TAGS = 20;

function invalid(message: string, field: string): AppError {
  return { code: "validation", message, field };
}

/** Checks the body types at runtime. */
function parseRequest(
  body: unknown
): { ok: true; request: ApplyOrganizationRequest } | { ok: false; error: AppError } {
  if (!isRecord(body)) return { ok: false, error: invalid("Choose a page.", "pageId") };
  const { pageId, subject, tags, structuredMarkdown } = body;

  if (typeof pageId !== "string") return { ok: false, error: invalid("Choose a page.", "pageId") };
  if (subject !== undefined && subject !== null && typeof subject !== "string") {
    return { ok: false, error: invalid("The subject must be text.", "subject") };
  }
  if (tags !== undefined) {
    if (
      !Array.isArray(tags) ||
      tags.length > MAX_TAGS ||
      !tags.every((tag: unknown) => typeof tag === "string")
    ) {
      return {
        ok: false,
        error: invalid(`Tags must be a list of at most ${MAX_TAGS} names.`, "tags"),
      };
    }
  }
  if (
    structuredMarkdown !== undefined &&
    structuredMarkdown !== null &&
    typeof structuredMarkdown !== "string"
  ) {
    return {
      ok: false,
      error: invalid("The structured content must be text.", "structuredMarkdown"),
    };
  }

  return {
    ok: true,
    request: {
      pageId,
      subject: subject as string | null | undefined,
      tags: tags as string[] | undefined,
      structuredMarkdown: structuredMarkdown as string | null | undefined,
    },
  };
}

/**
 * R18.3: apply accepted organizer suggestions to a page the student owns.
 * Success: `{ outcome }` (a part can still be reported as failed).
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;

  const checked = parseRequest(parsed.body);
  if (!checked.ok) return jsonError(checked.error);

  const result = await getApplyService().applyOrganization(checked.request);
  if (!result.ok) return jsonError(result.error);

  revalidatePath("/notes", "layout");
  revalidatePath("/subjects");
  revalidatePath("/tags");
  return NextResponse.json({ outcome: result.value });
}

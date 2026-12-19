import { NextResponse } from "next/server";
import { getAiService } from "@/lib/services/ai";
import { isRecord, jsonError, readJsonBody } from "@/lib/services/ai/http";

export const dynamic = "force-dynamic";

// 100,000 characters of input, with room for multi-byte text and JSON framing.
const MAX_BODY_BYTES = 1_000_000;

type Context = { params: { tool: string } };

/**
 * R18.1, R18.2, R18.4, R18.6-R18.8, R18.10-R18.14: run an AI tool.
 * Body: `{ pageId?: string, text?: string }` (exactly one). Success: `{ result }`.
 * Running a tool never changes stored content.
 */
export async function POST(request: Request, { params }: Context) {
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;

  const body = isRecord(parsed.body) ? parsed.body : {};
  const result = await getAiService().run(params.tool, {
    pageId: body.pageId,
    text: body.text,
  });
  if (!result.ok) return jsonError(result.error);
  return NextResponse.json({ result: result.value });
}

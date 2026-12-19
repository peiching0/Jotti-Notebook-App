import { NextResponse } from "next/server";
import type { AppError } from "@/lib/core/result";
import { getExportService } from "@/lib/services/export";
import { contentDisposition, errorBody, statusFor, validationError } from "@/lib/services/attachments/http";
import { isExportFormat, isExportItemType } from "@/lib/export/types";

export const dynamic = "force-dynamic";

type Context = { params: { itemType: string; itemId: string } };

function failure(error: AppError) {
  return NextResponse.json(errorBody(error), { status: statusFor(error) });
}

/**
 * R11.1-R11.4: export a notebook, section or page the student owns, as
 * `?format=md` or `?format=pdf`. The file is always sent as a download.
 */
export async function GET(request: Request, { params }: Context) {
  if (!isExportItemType(params.itemType)) {
    return failure(validationError("Choose a notebook, section or page to export.", "itemType"));
  }
  const format = new URL(request.url).searchParams.get("format");
  if (!isExportFormat(format)) {
    return failure(validationError("Choose Markdown or PDF.", "format"));
  }

  const result = await getExportService().exportItem(params.itemType, params.itemId, format);
  if (!result.ok) return failure(result.error);

  const file = result.value;
  // A fresh ArrayBuffer copy is a valid response body for any runtime.
  const body = new Uint8Array(file.bytes).buffer;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Length": String(file.bytes.length),
      "Content-Disposition": contentDisposition("attachment", file.filename),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

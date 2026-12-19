import { NextResponse } from "next/server";
import { getAttachmentService } from "@/lib/services/attachments";
import { contentDisposition, errorBody, statusFor } from "@/lib/services/attachments/http";

export const dynamic = "force-dynamic";

type Context = { params: { pageId: string; attachmentId: string } };

/**
 * R4.2, R4.5, R4.6, R4.8: return the stored file with its original name and
 * unchanged bytes. `?inline=1` displays a real raster image in the page;
 * everything else is always sent as a download.
 */
export async function GET(request: Request, { params }: Context) {
  const result = await getAttachmentService().download(params.pageId, params.attachmentId);
  if (!result.ok) {
    return NextResponse.json(errorBody(result.error), { status: statusFor(result.error) });
  }

  const file = result.value;
  const inline = new URL(request.url).searchParams.get("inline") === "1" && file.isImage;

  // A fresh ArrayBuffer copy is a valid response body for any runtime.
  const body = new Uint8Array(file.bytes).buffer;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Length": String(file.bytes.length),
      "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", file.filename),
      // A student's file must never be interpreted as a page of this site.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
}

/** R4.7, R4.6, R4.8: remove the attachment and its stored file. */
export async function DELETE(_request: Request, { params }: Context) {
  const result = await getAttachmentService().remove(params.pageId, params.attachmentId);
  if (!result.ok) {
    return NextResponse.json(errorBody(result.error), { status: statusFor(result.error) });
  }
  return NextResponse.json({ ok: true });
}

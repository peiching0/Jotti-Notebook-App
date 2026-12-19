import { NextResponse } from "next/server";
import { getAttachmentService } from "@/lib/services/attachments";
import { errorBody, statusFor, validationError } from "@/lib/services/attachments/http";
import { MAX_ATTACHMENT_BYTES } from "@/lib/services/attachments/rules";

export const dynamic = "force-dynamic";

// Multipart framing adds a little to the file itself.
const MAX_REQUEST_BYTES = MAX_ATTACHMENT_BYTES + 1024 * 1024;

type Context = { params: { pageId: string } };

/** R4.1: list the attachments on a page. */
export async function GET(_request: Request, { params }: Context) {
  const result = await getAttachmentService().list(params.pageId);
  if (!result.ok) {
    return NextResponse.json(errorBody(result.error), { status: statusFor(result.error) });
  }
  return NextResponse.json({ attachments: result.value });
}

/** R4.1-R4.4, R4.6: upload one file (form field `file`). */
export async function POST(request: Request, { params }: Context) {
  // Refuse an oversized body before reading it into memory. The service
  // measures the real byte count again, so this is only an early exit.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    const error = validationError("Files can be at most 25 megabytes.", "size");
    return NextResponse.json(errorBody(error), { status: statusFor(error) });
  }

  const chooseFile = validationError("Choose a file to upload.", "file");
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return NextResponse.json(errorBody(chooseFile), { status: statusFor(chooseFile) });
  }
  if (!(file instanceof File)) {
    return NextResponse.json(errorBody(chooseFile), { status: statusFor(chooseFile) });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await getAttachmentService().upload(params.pageId, {
    name: file.name,
    type: file.type,
    bytes,
  });
  if (!result.ok) {
    return NextResponse.json(errorBody(result.error), { status: statusFor(result.error) });
  }
  return NextResponse.json({ attachment: result.value }, { status: 201 });
}

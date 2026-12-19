import { NextResponse } from "next/server";
import type { AppError } from "@/lib/core/result";
import { getExportService } from "@/lib/services/export";
import { errorBody, statusFor, validationError } from "@/lib/services/attachments/http";
import { MAX_IMPORT_BYTES } from "@/lib/export/types";

export const dynamic = "force-dynamic";

// Multipart framing adds a little to the file itself.
const MAX_REQUEST_BYTES = MAX_IMPORT_BYTES + 1024 * 1024;

function failure(error: AppError) {
  return NextResponse.json(errorBody(error), { status: statusFor(error) });
}

/** R11.5-R11.9: import a Markdown or plain-text file (form fields `sectionId` and `file`). */
export async function POST(request: Request) {
  // Refuse an oversized body before reading it into memory. The service
  // measures the real byte count again, so this is only an early exit.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    return failure(validationError("Files can be at most 25 megabytes.", "size"));
  }

  const chooseFile = validationError("Choose a file to import.", "file");
  const chooseSection = validationError("Choose the section to import into.", "sectionId");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure(chooseFile);
  }

  const sectionId = form.get("sectionId");
  if (typeof sectionId !== "string" || sectionId.length === 0) return failure(chooseSection);
  const file = form.get("file");
  if (!(file instanceof File)) return failure(chooseFile);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await getExportService().importFile(sectionId, {
    name: file.name,
    type: file.type,
    bytes,
  });
  if (!result.ok) return failure(result.error);

  return NextResponse.json({ pages: result.value.pages }, { status: 201 });
}

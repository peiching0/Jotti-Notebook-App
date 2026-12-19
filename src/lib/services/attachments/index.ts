/**
 * Request-scoped Attachment_Service wired to Supabase. Server-only.
 */

import { createClient } from "@/lib/supabase/server";
import { createAttachmentService, type AttachmentService } from "./service";
import { createAttachmentStore, createBlobStore } from "./supabase-stores";

export function getAttachmentService(): AttachmentService {
  const supabase = createClient();
  return createAttachmentService(createAttachmentStore(supabase), createBlobStore(supabase));
}

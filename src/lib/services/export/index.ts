/**
 * Request-scoped Export_Service wired to Supabase and the real renderers.
 * Server-only.
 */

import { createClient } from "@/lib/supabase/server";
import { docToMarkdown, pageToMarkdown } from "@/lib/export/markdown";
import { parseImport } from "@/lib/export/import";
import { renderPdf } from "@/lib/export/pdf";
import { createExportService, type ExportService } from "./service";
import { createExportStore } from "./supabase-store";

export function getExportService(): ExportService {
  return createExportService(createExportStore(createClient()), {
    docToMarkdown,
    pageToMarkdown,
    renderPdf,
    parseImport,
  });
}

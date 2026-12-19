/**
 * Request-scoped Dashboard_Service wired to Supabase, the pure dashboard
 * assembly and the Organization_Service. Call from Server Components, Server
 * Actions and Route Handlers only.
 */

import { assembleDashboard } from "@/lib/dashboard/aggregate";
import { createClient } from "@/lib/supabase/server";
import { getOrganizationService } from "@/lib/services/organization";
import { isUuid } from "@/lib/services/organization/service";
import { createDashboardService, type DashboardService, type NotesPort } from "./service";
import { createDashboardStore } from "./supabase-store";

function createNotesPort(): NotesPort {
  const organization = getOrganizationService();
  return {
    async findDefaultSection() {
      const tree = await organization.loadTree();
      if (!tree.ok) return tree;
      // The tree is ordered oldest first: the newest section is the last one
      // of the last notebook that has any.
      for (let n = tree.value.length - 1; n >= 0; n--) {
        const sections = tree.value[n].sections;
        if (sections.length > 0) return { ok: true, value: { sectionId: sections[sections.length - 1].id } };
      }
      return { ok: true, value: null };
    },
    async findNotebookId(name) {
      const tree = await organization.loadTree();
      if (!tree.ok) return tree;
      const notebook = tree.value.find((n) => n.name === name);
      return { ok: true, value: notebook ? notebook.id : null };
    },
    createNotebook: (name) => organization.createNotebook(name),
    createSection: (notebookId, name) => organization.createSection(notebookId, name),
    createPage: (sectionId, title) => organization.createPage(sectionId, title),
  };
}

export function getDashboardService(): DashboardService {
  return createDashboardService(createDashboardStore(createClient()), {
    now: () => new Date(),
    assembleDashboard,
    notes: createNotesPort(),
    isUuid,
  });
}

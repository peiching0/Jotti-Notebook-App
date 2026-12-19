/**
 * Dashboard_Service: assembles the student's dashboard and creates a quick
 * note.
 *
 * Requirements: 14.1-14.11, 22.5-22.7.
 *
 * Loading is all-or-nothing (R14.11): any store failure, returned or thrown,
 * yields `service_unavailable` and no partial data. Cross-service work (the
 * notes port) is wired in index.ts, the only file that imports other services.
 */

import { type Result, err, ok } from "@/lib/core/result";
import type { OwnedRows } from "@/lib/dashboard/aggregate";
import type { DashboardData } from "@/lib/dashboard/types";

export interface StoreError {
  /** PostgreSQL / PostgREST error code, or NOT_AUTHENTICATED. */
  code?: string;
  message: string;
}

export const NOT_AUTHENTICATED = "NOT_AUTHENTICATED";

export interface DashboardStore {
  /** Everything the signed-in student owns, loaded all-or-nothing. */
  load(): Promise<{
    data: { userId: string; rows: OwnedRows } | null;
    error: StoreError | null;
  }>;
}

/** Notebook/section/page operations used by "quick create note", provided by the Organization_Service. */
export interface NotesPort {
  /** The student's most recently created section, or null when there is none. */
  findDefaultSection(): Promise<Result<{ sectionId: string } | null>>;
  /** The id of the student's notebook with exactly this name, or null. */
  findNotebookId(name: string): Promise<Result<string | null>>;
  createNotebook(name: string): Promise<Result<{ id: string }>>;
  createSection(notebookId: string, name: string): Promise<Result<{ id: string }>>;
  createPage(sectionId: string, title: string): Promise<Result<{ id: string }>>;
}

export interface DashboardDeps {
  now: () => Date;
  assembleDashboard: (input: { userId: string; now: Date; rows: OwnedRows }) => DashboardData;
  notes: NotesPort;
  isUuid?: (value: string) => boolean;
}

export const DEFAULT_NOTEBOOK_NAME = "My Notes";
export const DEFAULT_SECTION_NAME = "General";
export const UNTITLED_NOTE_TITLE = "Untitled note";
/** R14.6: how many titles are tried before giving up on a clash. */
export const MAX_TITLE_ATTEMPTS = 20;

/** Title for the nth attempt (1-based): "Untitled note", "Untitled note (2)", ... */
export function nextUntitledTitle(attempt: number): string {
  return attempt <= 1 ? UNTITLED_NOTE_TITLE : `${UNTITLED_NOTE_TITLE} (${attempt})`;
}

const UNAVAILABLE_MESSAGE = "The dashboard could not be loaded. Please try again.";
const NOTE_UNAVAILABLE_MESSAGE = "The note could not be created. Please try again.";

function isTitleClash(result: Result<unknown>): boolean {
  return (
    !result.ok &&
    result.error.code === "validation" &&
    result.error.field === "name" &&
    result.error.message.toLowerCase().includes("unique")
  );
}

export function createDashboardService(store: DashboardStore, deps: DashboardDeps) {
  const { notes } = deps;
  const validId = (value: string): boolean => (deps.isUuid ? deps.isUuid(value) : true);

  /** The section new notes go into, creating "My Notes" / "General" when the student has none. */
  async function resolveSection(): Promise<Result<string>> {
    const found = await notes.findDefaultSection();
    if (!found.ok) return found;
    if (found.value) {
      return validId(found.value.sectionId)
        ? ok(found.value.sectionId)
        : err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE);
    }

    const existing = await notes.findNotebookId(DEFAULT_NOTEBOOK_NAME);
    if (!existing.ok) return existing;
    let notebookId = existing.value;
    if (!notebookId) {
      const created = await notes.createNotebook(DEFAULT_NOTEBOOK_NAME);
      if (!created.ok) return created;
      notebookId = created.value.id;
    }
    if (!validId(notebookId)) return err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE);

    const section = await notes.createSection(notebookId, DEFAULT_SECTION_NAME);
    if (!section.ok) return section;
    return ok(section.value.id);
  }

  return {
    /** R14.1-R14.11 */
    async assemble(): Promise<Result<DashboardData>> {
      let loaded: Awaited<ReturnType<DashboardStore["load"]>>;
      try {
        loaded = await store.load();
      } catch {
        return err("service_unavailable", UNAVAILABLE_MESSAGE);
      }
      if (loaded.error) {
        return loaded.error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to see your dashboard.")
          : err("service_unavailable", UNAVAILABLE_MESSAGE);
      }
      if (!loaded.data) return err("service_unavailable", UNAVAILABLE_MESSAGE);

      try {
        return ok(
          deps.assembleDashboard({
            userId: loaded.data.userId,
            now: deps.now(),
            rows: loaded.data.rows,
          })
        );
      } catch {
        return err("service_unavailable", UNAVAILABLE_MESSAGE);
      }
    },

    /** R14.6: a new untitled note in the student's most recent section. */
    async quickCreateNote(): Promise<Result<{ pageId: string }>> {
      try {
        const section = await resolveSection();
        if (!section.ok) return section;

        let last: Result<{ id: string }> = err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE);
        for (let attempt = 1; attempt <= MAX_TITLE_ATTEMPTS; attempt++) {
          last = await notes.createPage(section.value, nextUntitledTitle(attempt));
          if (last.ok) {
            return validId(last.value.id)
              ? ok({ pageId: last.value.id })
              : err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE);
          }
          if (!isTitleClash(last)) return last;
        }
        return last.ok ? err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE) : last;
      } catch {
        return err("service_unavailable", NOTE_UNAVAILABLE_MESSAGE);
      }
    },
  };
}

export type DashboardService = ReturnType<typeof createDashboardService>;

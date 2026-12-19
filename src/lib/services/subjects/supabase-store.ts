/**
 * Supabase implementation of the Subject_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoreError, SubjectStore } from "./service";
import type { Subject, SubjectPage } from "./types";

const SUBJECT_COLUMNS = "id, name, color, description, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface SubjectRow {
  id: string;
  name: string;
  color: string;
  description: string;
  created_at: string;
}

interface PageRefRow {
  id: string;
  subject_id: string | null;
}

interface PageTitleRow {
  id: string;
  title: string | null;
}

function toSubject(row: SubjectRow): Subject {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    description: row.description,
    createdAt: row.created_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createSubjectStore(supabase: SupabaseClient): SubjectStore {
  return {
    async listSubjects() {
      const rows: SubjectRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("subjects")
          .select(SUBJECT_COLUMNS)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as SubjectRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toSubject), error: null };
    },

    async getSubject(subjectId) {
      const { data, error } = await supabase
        .from("subjects")
        .select(SUBJECT_COLUMNS)
        .eq("id", subjectId)
        .limit(1);
      const row = ((data ?? []) as unknown as SubjectRow[])[0];
      return { subject: row ? toSubject(row) : null, error: toError(error) };
    },

    async insertSubject(values) {
      const { data, error } = await supabase
        .from("subjects")
        .insert({ name: values.name, color: values.color, description: values.description })
        .select(SUBJECT_COLUMNS)
        .single();
      return {
        subject: data ? toSubject(data as unknown as SubjectRow) : null,
        error: toError(error),
      };
    },

    async updateSubject(subjectId, changes) {
      const { data, error } = await supabase
        .from("subjects")
        .update(changes)
        .eq("id", subjectId)
        .select(SUBJECT_COLUMNS);
      const row = ((data ?? []) as unknown as SubjectRow[])[0];
      return { subject: row ? toSubject(row) : null, error: toError(error) };
    },

    async deleteSubject(subjectId) {
      const { data, error } = await supabase
        .from("subjects")
        .delete()
        .eq("id", subjectId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listPageSubjectRefs() {
      const rows: PageRefRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("pages")
          .select("id, subject_id")
          .not("subject_id", "is", null)
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as PageRefRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map((row) => ({ subjectId: row.subject_id })), error: null };
    },

    async countPages(subjectId) {
      const { count, error } = await supabase
        .from("pages")
        .select("id", { count: "exact", head: true })
        .eq("subject_id", subjectId);
      if (error) return { count: null, error: toError(error) };
      return { count: count ?? 0, error: null };
    },

    async listPagesOfSubject(subjectId) {
      const rows: PageTitleRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("pages")
          .select("id, title")
          .eq("subject_id", subjectId)
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as PageTitleRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      const pages: SubjectPage[] = rows.map((row) => ({ id: row.id, title: row.title ?? "" }));
      return { data: pages, error: null };
    },

    async assignPage(pageId, subjectId) {
      const { data, error } = await supabase
        .from("pages")
        .update({ subject_id: subjectId })
        .eq("id", pageId)
        .select("id");
      return { assigned: (data ?? []).length > 0, error: toError(error) };
    },
  };
}

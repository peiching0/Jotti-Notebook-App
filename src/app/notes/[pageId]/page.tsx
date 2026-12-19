import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AttachmentPanel } from "@/components/notes/AttachmentPanel";
import { PageEditor } from "@/components/notes/PageEditor";
import { ShareDialog } from "@/components/sharing/ShareDialog";
import { SubjectPicker } from "@/components/subjects/SubjectPicker";
import { TagPicker } from "@/components/tags/TagPicker";
import { getAttachmentService } from "@/lib/services/attachments";
import { getEditorService } from "@/lib/services/editor";
import { isUuid } from "@/lib/services/organization/service";
import { getSubjectService } from "@/lib/services/subjects";
import { getTagService } from "@/lib/services/tags";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Page – Jotti" };

type Level = "owner" | "edit" | "view" | "none";

async function pageAccess(
  supabase: ReturnType<typeof createClient>,
  pageId: string
): Promise<Level> {
  if (!isUuid(pageId)) return "none";
  const { data } = await supabase.rpc("my_page_access", { p_page_id: pageId });
  return data === "owner" || data === "edit" || data === "view" ? data : "none";
}

export default async function PageView({ params }: { params: { pageId: string } }) {
  const supabase = createClient();

  const [loaded, level, attachments] = await Promise.all([
    getEditorService().loadContent(params.pageId),
    pageAccess(supabase, params.pageId),
    getAttachmentService().list(params.pageId),
  ]);

  if (!loaded.ok) {
    // A missing page and a page the student may not access look the same.
    if (loaded.error.code === "not_authorized") notFound();
    throw new Error(loaded.error.message);
  }
  if (level === "none") notFound();
  const page = loaded.value;

  // The owner and edit recipients change content (R10.8); view recipients
  // only read (R10.7). Tags, subjects and sharing belong to the owner.
  const isOwner = level === "owner";
  const editable = level === "owner" || level === "edit";

  const { data: auth } = await supabase.auth.getUser();

  // Owner-only extras are not even loaded for recipients.
  const tagService = getTagService();
  const [pageTags, allTags, subjects, subjectRow] = isOwner
    ? await Promise.all([
        tagService.tagsForTarget("page", page.id),
        tagService.listTags(),
        getSubjectService().list(),
        supabase.from("pages").select("subject_id").eq("id", page.id).maybeSingle(),
      ])
    : [null, null, null, null];
  const currentSubjectId =
    (subjectRow?.data as { subject_id: string | null } | null)?.subject_id ?? null;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      {level === "edit" ? (
        <p className="rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink-muted">
          Shared with you. You can edit this page.
        </p>
      ) : null}

      <PageEditor
        // A fresh editor per page, so state never leaks between pages.
        key={page.id}
        pageId={page.id}
        userId={auth.user?.id ?? ""}
        initialTitle={page.title}
        initialDescription={page.description}
        initialDoc={page.doc}
        initialVersion={page.version}
        initialPinned={page.pinned}
        initialFavorite={page.favorite}
        editable={editable}
      />

      {isOwner && subjects && pageTags && allTags ? (
        <>
          <section aria-label="Sharing" className="space-y-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">Sharing</h2>
            <ShareDialog itemType="page" itemId={page.id} itemName={page.title} />
          </section>
          <section aria-label="Subject" className="space-y-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">Subject</h2>
            <SubjectPicker
              key={`subject-${page.id}`}
              pageId={page.id}
              subjects={subjects.ok ? subjects.value : []}
              currentSubjectId={currentSubjectId}
              canEdit={subjects.ok}
            />
          </section>
          <section aria-label="Tags" className="space-y-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">Tags</h2>
            <TagPicker
              key={`tags-${page.id}`}
              targetType="page"
              targetId={page.id}
              initialTags={pageTags.ok ? pageTags.value : []}
              allTags={allTags.ok ? allTags.value : []}
              canEdit={pageTags.ok && allTags.ok}
            />
          </section>
        </>
      ) : null}

      <AttachmentPanel
        key={`attachments-${page.id}`}
        pageId={page.id}
        initialAttachments={attachments.ok ? attachments.value : []}
        initialError={attachments.ok ? null : attachments.error.message}
        canEdit={editable}
      />
    </div>
  );
}

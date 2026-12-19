"use client";

import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import CharacterCount from "@tiptap/extension-character-count";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  loadPageAction,
  setFavoriteAction,
  setPinnedAction,
  updateDetailsAction,
} from "@/app/notes/[pageId]/actions";
import { MAX_CONTENT_CHARS, parseDoc, validateLinkUrl, type DocNode } from "@/lib/core/doc";
import { createAutosaver, type Autosaver, type AutosaveStatus } from "@/lib/sync/autosave";
import { createBrowserOutbox } from "@/lib/sync/outbox";
import {
  createPageSync,
  type ConflictChoice,
  type PageSync,
  type SyncState,
} from "@/lib/sync/page-sync";
import { createPageTransport } from "@/lib/sync/page-transport";
import { usePageRealtime } from "@/lib/sync/use-page-realtime";

interface PageEditorProps {
  pageId: string;
  /** Scopes the local outbox so students sharing a device never mix content. */
  userId: string;
  initialTitle: string;
  initialDescription: string;
  initialDoc: DocNode;
  initialVersion: number;
  initialPinned: boolean;
  initialFavorite: boolean;
  /** False for pages the student may only read. */
  editable: boolean;
}

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

function toEditorContent(doc: unknown) {
  const candidate = doc as { content?: unknown[] } | null;
  return candidate && Array.isArray(candidate.content) && candidate.content.length > 0
    ? (doc as DocNode)
    : EMPTY_DOC;
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

function ToolbarButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep the editor selection when a toolbar button is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`min-w-[2rem] rounded-lg px-2 py-1 text-sm transition-colors disabled:opacity-40 ${
        active ? "bg-sky-accent/60 font-bold text-ink" : "text-ink-muted hover:bg-sky-softer"
      }`}
    >
      {children}
    </button>
  );
}

function Separator() {
  return <span className="mx-1 h-5 w-px bg-sky-soft" aria-hidden="true" />;
}

function LinkForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: string;
  onSubmit: (url: string) => string | null;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  return (
    <form
      className="flex flex-wrap items-start gap-2 rounded-xl bg-sky-softer p-2"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setError(onSubmit(url));
      }}
    >
      <div className="min-w-[14rem] flex-1">
        <label htmlFor={id} className="sr-only">
          Link address
        </label>
        <input
          id={id}
          autoFocus
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
          }}
          placeholder="https://example.com"
          className="input-field py-1.5 text-sm"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? (
          <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-rose-600">
            {error}
          </p>
        ) : null}
      </div>
      <button type="submit" className="btn-primary px-3 py-1 text-xs">
        Apply link
      </button>
      <button type="button" onClick={onCancel} className="btn-ghost px-3 py-1 text-xs">
        Cancel
      </button>
    </form>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const [linkOpen, setLinkOpen] = useState(false);

  /** Returns an error message, or null once the link is applied. */
  function applyLink(raw: string): string | null {
    const url = validateLinkUrl(raw);
    if (!url.ok) return url.error.message;

    const { from, to } = editor.state.selection;
    if (from === to && !editor.isActive("link")) {
      // Nothing selected: insert the address itself as linked text.
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: url.value,
          marks: [{ type: "link", attrs: { href: url.value } }],
        })
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: url.value }).run();
    }
    setLinkOpen(false);
    return null;
  }

  const chain = () => editor.chain().focus();

  return (
    <div className="space-y-2">
      <div
        role="toolbar"
        aria-label="Formatting"
        className="flex flex-wrap items-center gap-0.5 rounded-xl bg-white p-1 shadow-soft"
      >
        <ToolbarButton
          label="Bold"
          active={editor.isActive("bold")}
          onClick={() => chain().toggleBold().run()}
        >
          <strong>B</strong>
        </ToolbarButton>
        <ToolbarButton
          label="Italic"
          active={editor.isActive("italic")}
          onClick={() => chain().toggleItalic().run()}
        >
          <em>I</em>
        </ToolbarButton>
        <ToolbarButton
          label="Underline"
          active={editor.isActive("underline")}
          onClick={() => chain().toggleUnderline().run()}
        >
          <span className="underline">U</span>
        </ToolbarButton>
        <ToolbarButton
          label="Highlight"
          active={editor.isActive("highlight")}
          onClick={() => chain().toggleHighlight().run()}
        >
          <span className="rounded bg-yellow-200 px-1">H</span>
        </ToolbarButton>

        <Separator />

        {([1, 2, 3] as const).map((level) => (
          <ToolbarButton
            key={level}
            label={`Heading ${level}`}
            active={editor.isActive("heading", { level })}
            onClick={() => chain().toggleHeading({ level }).run()}
          >
            H{level}
          </ToolbarButton>
        ))}

        <Separator />

        <ToolbarButton
          label="Bulleted list"
          active={editor.isActive("bulletList")}
          onClick={() => chain().toggleBulletList().run()}
        >
          • List
        </ToolbarButton>
        <ToolbarButton
          label="Numbered list"
          active={editor.isActive("orderedList")}
          onClick={() => chain().toggleOrderedList().run()}
        >
          1. List
        </ToolbarButton>
        <ToolbarButton
          label="Checklist"
          active={editor.isActive("taskList")}
          onClick={() => chain().toggleTaskList().run()}
        >
          ☑ Checklist
        </ToolbarButton>

        <Separator />

        <ToolbarButton
          label="Insert link"
          active={editor.isActive("link") || linkOpen}
          onClick={() => setLinkOpen((open) => !open)}
        >
          Link
        </ToolbarButton>
        <ToolbarButton
          label="Remove link"
          disabled={!editor.isActive("link")}
          onClick={() => chain().extendMarkRange("link").unsetLink().run()}
        >
          Unlink
        </ToolbarButton>
      </div>

      {linkOpen ? (
        <LinkForm
          initial={(editor.getAttributes("link").href as string | undefined) ?? ""}
          onSubmit={applyLink}
          onCancel={() => setLinkOpen(false)}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Title and description
// ---------------------------------------------------------------------------

function DetailsFields({
  pageId,
  initialTitle,
  initialDescription,
  editable,
}: {
  pageId: string;
  initialTitle: string;
  initialDescription: string;
  editable: boolean;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const saved = useRef({ title: initialTitle, description: initialDescription });
  const [errors, setErrors] = useState<{ title?: string; description?: string }>({});
  const titleId = useId();
  const descriptionId = useId();

  async function commit(field: "title" | "description") {
    const value = field === "title" ? title : description;
    if (value === saved.current[field]) return;

    try {
      const result = await updateDetailsAction(pageId, { [field]: value });
      if (!result.ok) {
        setErrors((prev) => ({ ...prev, [field]: result.message }));
        return;
      }
      saved.current = { title: result.title, description: result.description };
      setTitle(result.title);
      setDescription(result.description);
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    } catch {
      setErrors((prev) => ({ ...prev, [field]: "Couldn't reach the server. Try again." }));
    }
  }

  return (
    <div className="space-y-2">
      <div>
        <label htmlFor={titleId} className="sr-only">
          Page title
        </label>
        <input
          id={titleId}
          value={title}
          readOnly={!editable}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => commit("title")}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          aria-invalid={errors.title ? true : undefined}
          aria-describedby={errors.title ? `${titleId}-error` : undefined}
          className="w-full border-0 border-b-2 border-transparent bg-transparent px-0 py-1 text-3xl font-bold placeholder:text-ink-muted/50 focus:border-sky-accent focus:outline-none"
        />
        {errors.title ? (
          <p id={`${titleId}-error`} role="alert" className="mt-1 text-sm text-rose-600">
            {errors.title}
          </p>
        ) : null}
      </div>
      <div>
        <label htmlFor={descriptionId} className="sr-only">
          Page description
        </label>
        <input
          id={descriptionId}
          value={description}
          readOnly={!editable}
          placeholder={editable ? "Add a short description" : ""}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={() => commit("description")}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
          className="w-full border-0 bg-transparent px-0 py-1 text-ink-muted placeholder:text-ink-muted/50 focus:outline-none"
        />
        {errors.description ? (
          <p id={`${descriptionId}-error`} role="alert" className="mt-1 text-sm text-rose-600">
            {errors.description}
          </p>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

export function PageEditor({
  pageId,
  userId,
  initialTitle,
  initialDescription,
  initialDoc,
  initialVersion,
  initialPinned,
  initialFavorite,
  editable,
}: PageEditorProps) {
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>("saved");
  const [syncState, setSyncState] = useState<SyncState>({ phase: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [characters, setCharacters] = useState(0);
  const [pinned, setPinned] = useState(initialPinned);
  const [favorite, setFavorite] = useState(initialFavorite);
  const [flagError, setFlagError] = useState<string | null>(null);

  const autosaverRef = useRef<Autosaver | null>(null);
  const syncRef = useRef<PageSync | null>(null);
  const autosaveStatusRef = useRef<AutosaveStatus>("saved");
  // Captured once. The server re-renders this page's props when the title or
  // sidebar changes; the sync wiring must not be rebuilt (and its unsaved
  // state lost) because of that.
  const initialRef = useRef({ version: initialVersion, doc: initialDoc });

  const editor = useEditor({
    // Render on the client only; the editor needs the DOM.
    immediatelyRender: false,
    editable,
    extensions: [
      // Only the formatting the page model supports (see lib/core/doc.ts).
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        blockquote: false,
        code: false,
        codeBlock: false,
        hardBreak: false,
        horizontalRule: false,
        strike: false,
      }),
      Underline,
      Highlight,
      Link.configure({
        openOnClick: !editable,
        autolink: false,
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // R3.7: input beyond the limit is rejected.
      CharacterCount.configure({ limit: MAX_CONTENT_CHARS }),
    ],
    content: toEditorContent(initialDoc),
    editorProps: {
      attributes: {
        class: "editor-content",
        "aria-label": "Page content",
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onCreate: ({ editor: created }) => {
      setCharacters(created.storage.characterCount.characters());
    },
    onUpdate: ({ editor: updated }) => {
      setCharacters(updated.storage.characterCount.characters());
      autosaverRef.current?.notifyEdit();
    },
  });

  /** Replace the editor content without counting it as an edit. */
  const replaceContent = useCallback(
    (doc: unknown) => {
      if (!editor) return;
      editor.commands.setContent(toEditorContent(doc) as never, false);
      setCharacters(editor.storage.characterCount.characters());
    },
    [editor]
  );

  // Wire autosave (3 s idle, 10 s retry), the page sync client and the outbox.
  useEffect(() => {
    if (!editor || !editable || !userId) return;

    const outbox = createBrowserOutbox();
    const sync = createPageSync({
      userId,
      pageId,
      initialVersion: initialRef.current.version,
      getContent: () => {
        const parsed = parseDoc(editor.getJSON(), { dropInvalidLinks: true });
        return parsed.ok ? parsed.value : editor.getJSON();
      },
      transport: createPageTransport(pageId),
      outbox,
      onState: setSyncState,
      onRecovered: () => autosaverRef.current?.acknowledgeSaved(),
    });
    const autosaver = createAutosaver({
      save: () => sync.save(),
      onStatusChange: (status) => {
        autosaveStatusRef.current = status;
        setAutosaveStatus(status);
      },
    });
    syncRef.current = sync;
    autosaverRef.current = autosaver;

    // R9.2: content kept on this device from an earlier session that never
    // reached the server is put back and saved. If the page moved on in the
    // meantime, the save reports a conflict and both versions are kept.
    let cancelled = false;
    outbox
      .get(userId, pageId)
      .then((entry) => {
        if (cancelled || !entry || entry.status === "rejected") return;
        const restored = parseDoc(entry.content, { dropInvalidLinks: true });
        if (!restored.ok) return;

        // The tab may have closed right after a save that did succeed. If the
        // retained content is what the server already has, there is nothing
        // to restore.
        const onServer = parseDoc(initialRef.current.doc, { dropInvalidLinks: true });
        if (onServer.ok && JSON.stringify(onServer.value) === JSON.stringify(restored.value)) {
          void outbox.remove(userId, pageId);
          return;
        }

        sync.restoreVersion(entry.baseVersion);
        replaceContent(restored.value);
        setNotice("Restored changes that were saved on this device but not yet synced.");
        autosaver.notifyEdit();
      })
      .catch(() => undefined);

    // R9.4: retry the retained content when connectivity returns.
    const onOnline = () => {
      void sync.retryOnReconnect();
    };
    window.addEventListener("online", onOnline);

    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
      autosaver.dispose();
      autosaverRef.current = null;
      syncRef.current = null;
    };
  }, [editor, editable, userId, pageId, replaceContent]);

  /** R9.6: show content saved from another device when nothing is unsaved here. */
  const refreshIfNewer = useCallback(
    async (knownRemoteVersion?: number) => {
      const sync = syncRef.current;
      if (!sync) return;
      if (knownRemoteVersion !== undefined && knownRemoteVersion <= sync.getVersion()) return;
      // Unsaved local edits are never overwritten; saving them reports a
      // conflict if the page changed, and both versions are kept.
      if (autosaveStatusRef.current !== "saved") return;

      try {
        const remote = await loadPageAction(pageId);
        if (!remote.ok) return;
        if (remote.version <= sync.getVersion()) return;
        // The student may have started typing while this request ran.
        if (autosaveStatusRef.current !== "saved") return;
        replaceContent(remote.doc);
        sync.adoptVersion(remote.version);
        setNotice("This page was updated from another device.");
      } catch {
        // Offline; the next signal or focus event tries again.
      }
    },
    [pageId, replaceContent]
  );

  usePageRealtime(pageId, (version) => {
    void refreshIfNewer(version);
  });

  // Realtime can miss events while the tab sleeps, so also check on return.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshIfNewer();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshIfNewer]);

  // Warn before leaving with content that has not reached the server.
  const unsaved = editable && (autosaveStatus !== "saved" || syncState.phase !== "idle");
  useEffect(() => {
    if (!unsaved) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [unsaved]);

  async function resolveConflict(choice: ConflictChoice) {
    const sync = syncRef.current;
    if (!sync || resolving) return;
    setResolving(true);
    setConflictError(null);
    try {
      const result = await sync.resolveConflict(choice);
      if (!result.ok) {
        setConflictError(result.message);
        return;
      }
      if (result.replaceContent !== undefined) replaceContent(result.replaceContent);
      setNotice(result.notice ?? null);
      autosaverRef.current?.acknowledgeSaved();
    } finally {
      setResolving(false);
    }
  }

  async function toggleFlag(
    kind: "pin" | "favorite",
    current: boolean,
    apply: (value: boolean) => void
  ) {
    setFlagError(null);
    try {
      const result =
        kind === "pin"
          ? await setPinnedAction(pageId, !current)
          : await setFavoriteAction(pageId, !current);
      if (result.ok) apply(result.value);
      else setFlagError(result.message);
    } catch {
      setFlagError("Couldn't reach the server. Try again.");
    }
  }

  const limitReached = characters >= MAX_CONTENT_CHARS;
  const problem =
    syncState.phase === "offline" ||
    syncState.phase === "exhausted" ||
    syncState.phase === "error"
      ? syncState.message
      : null;

  return (
    <div
      className="mx-auto max-w-3xl space-y-4"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          void autosaverRef.current?.flush();
        }
      }}
    >
      <DetailsFields
        pageId={pageId}
        initialTitle={initialTitle}
        initialDescription={initialDescription}
        editable={editable}
      />

      {editable ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={pinned}
            onClick={() => toggleFlag("pin", pinned, setPinned)}
            className={`rounded-pill px-3 py-1 text-sm ${
              pinned ? "bg-sky-accent/60 font-semibold" : "text-ink-muted hover:bg-sky-softer"
            }`}
          >
            {pinned ? "📌 Pinned" : "Pin"}
          </button>
          <button
            type="button"
            aria-pressed={favorite}
            onClick={() => toggleFlag("favorite", favorite, setFavorite)}
            className={`rounded-pill px-3 py-1 text-sm ${
              favorite ? "bg-yellow-100 font-semibold" : "text-ink-muted hover:bg-sky-softer"
            }`}
          >
            {favorite ? "★ Favorite" : "☆ Favorite"}
          </button>
          {flagError ? (
            <span role="alert" className="text-xs text-rose-600">
              {flagError}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink-muted">
          View only. You can read this page but not change it.
        </p>
      )}

      {syncState.phase === "conflict" ? (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <p className="font-semibold">{syncState.message}</p>
          <p>Nothing has been discarded. Your version is still in the editor.</p>
          {conflictError ? <p className="text-rose-700">{conflictError}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={resolving}
              onClick={() => resolveConflict("keep-both")}
              className="btn-primary px-3 py-1 text-xs"
            >
              Keep both (save mine as a copy)
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => resolveConflict("keep-mine")}
              className="btn-ghost px-3 py-1 text-xs"
            >
              Keep my version
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => resolveConflict("keep-theirs")}
              className="btn-ghost px-3 py-1 text-xs"
            >
              Use the other version
            </button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p
          role="status"
          className="flex items-start justify-between gap-2 rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="text-ink-muted hover:text-ink"
          >
            ×
          </button>
        </p>
      ) : null}

      {editor ? (
        <>
          {editable ? <Toolbar editor={editor} /> : null}
          <div className="card min-h-[50vh]">
            <EditorContent editor={editor} />
          </div>
        </>
      ) : (
        <div
          role="status"
          aria-label="Loading editor"
          className="card min-h-[50vh] animate-pulse bg-sky-softer"
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div aria-live="polite">
          {problem ? (
            <span role="alert" className="text-rose-600">
              {problem}
            </span>
          ) : autosaveStatus === "dirty" ? (
            <span className="text-ink-muted">Unsaved changes</span>
          ) : autosaveStatus === "saving" ? (
            <span className="text-ink-muted">Saving…</span>
          ) : syncState.phase === "conflict" ? (
            <span className="text-amber-800">Waiting for your choice</span>
          ) : (
            <span className="text-ink-muted">All changes saved</span>
          )}
        </div>

        <div className="flex items-center gap-3">
          <span className={limitReached ? "font-semibold text-rose-600" : "text-ink-muted"}>
            {characters.toLocaleString("en-US")} / {MAX_CONTENT_CHARS.toLocaleString("en-US")}
          </span>
          {editable ? (
            <button
              type="button"
              onClick={() => void autosaverRef.current?.flush()}
              disabled={autosaveStatus === "saving" || autosaveStatus === "saved"}
              className="btn-primary px-4 py-1.5 text-sm"
            >
              Save now
            </button>
          ) : null}
        </div>
      </div>

      {limitReached ? (
        <p role="status" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          Maximum length reached ({MAX_CONTENT_CHARS.toLocaleString("en-US")} characters).
          Further input is ignored.
        </p>
      ) : null}
    </div>
  );
}

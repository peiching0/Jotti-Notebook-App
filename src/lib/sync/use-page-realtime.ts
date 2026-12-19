"use client";

import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";

/**
 * Subscribes to updates of one page (R9.6). Supabase Realtime applies Row
 * Level Security per subscriber, so only pages the student can read arrive.
 * The payload is used only as a signal: `onVersion` receives the new version
 * and the caller fetches the content through the normal path.
 *
 * Failing to subscribe is not an error for the student; the editor also
 * checks for newer content when the tab regains focus.
 */
export function usePageRealtime(pageId: string, onVersion: (version: number) => void) {
  const handler = useRef(onVersion);
  useEffect(() => {
    handler.current = onVersion;
  }, [onVersion]);

  useEffect(() => {
    let supabase: ReturnType<typeof createClient>;
    try {
      supabase = createClient();
    } catch {
      return;
    }

    const channel = supabase
      .channel(`page:${pageId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "pages", filter: `id=eq.${pageId}` },
        (payload) => {
          const version = Number((payload.new as { version?: number | string }).version);
          if (Number.isFinite(version)) handler.current(version);
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [pageId]);
}

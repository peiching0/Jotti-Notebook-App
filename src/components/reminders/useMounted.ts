"use client";

import { useEffect, useState } from "react";

/** False during server rendering and hydration, true afterwards. Local-time text waits for it. */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  return mounted;
}

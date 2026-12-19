"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NAV_ITEMS, isNavActive, showsShell } from "@/lib/ui/nav";

/**
 * Left-hand sidebar around signed-in pages. On small screens the sidebar is a
 * drawer opened from a top bar; from the `md` breakpoint it is always visible.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);

  // Close the drawer after navigating.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  if (!showsShell(pathname)) return <>{children}</>;

  return (
    <div className="min-h-screen md:flex">
      <header className="flex items-center justify-between border-b border-sky-accent/40 bg-white px-4 py-3 md:hidden">
        <Link href="/" className="text-xl font-bold text-sky-deep">
          Jotti
        </Link>
        <button
          type="button"
          className="btn-ghost"
          aria-expanded={open}
          aria-controls="app-sidebar"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close menu" : "Menu"}
        </button>
      </header>

      <aside
        id="app-sidebar"
        className={`${open ? "block" : "hidden"} border-b border-sky-accent/40 bg-white p-4 md:sticky md:top-0 md:block md:h-screen md:w-60 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r`}
      >
        <Link href="/" className="mb-4 hidden text-2xl font-bold text-sky-deep md:block">
          Jotti
        </Link>
        <nav aria-label="Main">
          <ul className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = isNavActive(item, pathname);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`block rounded-xl px-3 py-2 font-medium transition-colors duration-200 ease-smooth ${
                      active ? "bg-sky-soft text-sky-deep" : "text-ink-muted hover:bg-sky-softer"
                    }`}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </aside>

      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

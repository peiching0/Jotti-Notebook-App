import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { DashboardError } from "@/components/dashboard/DashboardError";
import { DashboardView } from "@/components/dashboard/DashboardView";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { getDashboardService } from "@/lib/services/dashboard";
import { createClient } from "@/lib/supabase/server";

export default async function HomePage() {
  const supabase = createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/sign-in");

  const result = await getDashboardService().assemble();
  if (!result.ok && result.error.code === "not_authorized") redirect("/sign-in");

  return (
    <main className="min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 pt-4">
        <h1 className="text-2xl font-bold text-sky-deep">Jotti</h1>
        <nav className="flex items-center gap-2" aria-label="Account">
          <NotificationBell />
          <SignOutButton />
        </nav>
      </header>
      {result.ok ? <DashboardView data={result.value} /> : <DashboardError />}
    </main>
  );
}

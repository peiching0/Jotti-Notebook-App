import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ProfileForm } from "@/components/auth/ProfileForm";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Settings – Jotti" };

export default async function SettingsPage() {
  const supabase = createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/sign-in?next=%2Fsettings");

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("display_name, profile_details")
    .eq("id", auth.user.id)
    .maybeSingle();

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between">
        <Link href="/" className="text-2xl font-bold text-sky-deep">
          Jotti
        </Link>
        <SignOutButton />
      </header>

      <section className="card">
        <h1 className="mb-4 text-xl font-semibold">Profile</h1>
        {error || !profile ? (
          <p role="alert" className="text-sm text-rose-700">
            Your profile could not be loaded. Please refresh the page.
          </p>
        ) : (
          <ProfileForm
            displayName={profile.display_name}
            profileDetails={profile.profile_details}
          />
        )}
      </section>
    </main>
  );
}

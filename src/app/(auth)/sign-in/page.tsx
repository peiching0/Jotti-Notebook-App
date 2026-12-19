import type { Metadata } from "next";
import { SignInForm } from "@/components/auth/SignInForm";
import { safeNextPath } from "@/lib/auth/routes";

export const metadata: Metadata = { title: "Sign in – Jotti" };

export default function SignInPage({
  searchParams,
}: {
  searchParams: { next?: string; reset?: string };
}) {
  const next = safeNextPath(searchParams.next);

  return (
    <>
      <h2 className="mb-4 text-xl font-semibold">Sign in</h2>
      {searchParams.reset === "1" ? (
        <p
          role="status"
          className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
        >
          Your password was updated. Sign in with your new password.
        </p>
      ) : null}
      <SignInForm next={next} />
    </>
  );
}

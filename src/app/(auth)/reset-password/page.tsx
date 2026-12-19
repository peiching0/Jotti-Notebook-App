import type { Metadata } from "next";
import Link from "next/link";
import { ResetPasswordForm } from "@/components/auth/ResetPasswordForm";
import { INVALID_RESET_MESSAGE } from "@/lib/services/account/service";

export const metadata: Metadata = { title: "Choose a new password – Jotti" };

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: { code?: string };
}) {
  const code = typeof searchParams.code === "string" ? searchParams.code : "";

  if (!code) {
    return (
      <>
        <h2 className="mb-2 text-xl font-semibold">Choose a new password</h2>
        <p role="alert" className="text-sm text-rose-700">
          {INVALID_RESET_MESSAGE}
        </p>
        <p className="mt-4 text-sm">
          <Link href="/forgot-password" className="text-sky-deep hover:underline">
            Request a new link
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <h2 className="mb-4 text-xl font-semibold">Choose a new password</h2>
      <ResetPasswordForm code={code} />
    </>
  );
}

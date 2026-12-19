import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";

export const metadata: Metadata = { title: "Reset password – Jotti" };

export default function ForgotPasswordPage() {
  return (
    <>
      <h2 className="mb-1 text-xl font-semibold">Forgot your password?</h2>
      <p className="mb-4 text-sm text-ink-muted">
        Enter your email and we&apos;ll send you a link to choose a new one.
      </p>
      <ForgotPasswordForm />
    </>
  );
}

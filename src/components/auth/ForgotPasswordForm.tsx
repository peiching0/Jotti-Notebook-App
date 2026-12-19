"use client";

import Link from "next/link";
import { useFormState } from "react-dom";
import { requestPasswordResetAction } from "@/app/(auth)/actions";
import { initialFormState } from "@/lib/auth/form-state";
import { FormBanner, SubmitButton, TextField } from "./form-parts";

export function ForgotPasswordForm() {
  const [state, formAction] = useFormState(
    requestPasswordResetAction,
    initialFormState
  );

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormBanner state={state} />
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <SubmitButton pendingLabel="Sending…">Send reset instructions</SubmitButton>
      <p className="text-center text-sm">
        <Link href="/sign-in" className="text-sky-deep hover:underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}

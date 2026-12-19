"use client";

import Link from "next/link";
import { useFormState } from "react-dom";
import { registerAction } from "@/app/(auth)/actions";
import { initialFormState } from "@/lib/auth/form-state";
import {
  FormBanner,
  SubmitButton,
  TextField,
  useClearPasswordsOnResult,
} from "./form-parts";

export function RegisterForm() {
  const [state, formAction] = useFormState(registerAction, initialFormState);
  const formRef = useClearPasswordsOnResult(state);

  return (
    <form ref={formRef} action={formAction} className="space-y-4" noValidate>
      <FormBanner state={state} />
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <TextField
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        hint="8 to 128 characters."
        error={state.fieldErrors?.password}
      />
      <SubmitButton pendingLabel="Creating account…">Create account</SubmitButton>
      <p className="text-center text-sm text-ink-muted">
        Already have an account?{" "}
        <Link href="/sign-in" className="text-sky-deep hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}

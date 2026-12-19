"use client";

import Link from "next/link";
import { useFormState } from "react-dom";
import { signInAction } from "@/app/(auth)/actions";
import { initialFormState } from "@/lib/auth/form-state";
import {
  FormBanner,
  SubmitButton,
  TextField,
  useClearPasswordsOnResult,
} from "./form-parts";

export function SignInForm({ next }: { next?: string }) {
  const [state, formAction] = useFormState(signInAction, initialFormState);
  const formRef = useClearPasswordsOnResult(state);

  return (
    <form ref={formRef} action={formAction} className="space-y-4" noValidate>
      <FormBanner state={state} />
      <input type="hidden" name="next" value={next ?? ""} />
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
        autoComplete="current-password"
        error={state.fieldErrors?.password}
      />
      <SubmitButton pendingLabel="Signing in…">Sign in</SubmitButton>
      <div className="flex justify-between text-sm">
        <Link href="/forgot-password" className="text-sky-deep hover:underline">
          Forgot password?
        </Link>
        <Link href="/register" className="text-sky-deep hover:underline">
          Create an account
        </Link>
      </div>
    </form>
  );
}

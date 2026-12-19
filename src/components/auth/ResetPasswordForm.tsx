"use client";

import { useFormState } from "react-dom";
import { resetPasswordAction } from "@/app/(auth)/actions";
import { initialFormState } from "@/lib/auth/form-state";
import {
  FormBanner,
  SubmitButton,
  TextField,
  useClearPasswordsOnResult,
} from "./form-parts";

export function ResetPasswordForm({ code }: { code: string }) {
  const [state, formAction] = useFormState(resetPasswordAction, initialFormState);
  const formRef = useClearPasswordsOnResult(state);

  return (
    <form ref={formRef} action={formAction} className="space-y-4" noValidate>
      <FormBanner state={state} />
      <input type="hidden" name="code" value={code} />
      <TextField
        name="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        hint="8 to 128 characters."
        error={state.fieldErrors?.password}
      />
      <TextField
        name="confirmPassword"
        label="Confirm new password"
        type="password"
        autoComplete="new-password"
        error={state.fieldErrors?.confirmPassword}
      />
      <SubmitButton pendingLabel="Updating…">Update password</SubmitButton>
    </form>
  );
}

"use client";

import { useFormState } from "react-dom";
import { updateProfileAction } from "@/app/(auth)/actions";
import { initialFormState } from "@/lib/auth/form-state";
import { FormBanner, SubmitButton, TextField } from "./form-parts";

interface ProfileFormProps {
  displayName: string;
  profileDetails: string;
}

export function ProfileForm({ displayName, profileDetails }: ProfileFormProps) {
  const [state, formAction] = useFormState(updateProfileAction, initialFormState);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormBanner state={state} />
      <TextField
        name="displayName"
        label="Display name"
        autoComplete="nickname"
        hint="1 to 100 characters."
        defaultValue={state.values?.displayName ?? displayName}
        error={state.fieldErrors?.displayName}
      />
      <TextField
        name="profileDetails"
        label="About you"
        multiline
        hint="Optional, up to 500 characters."
        defaultValue={state.values?.profileDetails ?? profileDetails}
        error={state.fieldErrors?.profileDetails}
      />
      <SubmitButton pendingLabel="Saving…">Save profile</SubmitButton>
    </form>
  );
}

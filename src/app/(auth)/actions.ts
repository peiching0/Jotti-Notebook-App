"use server";

import { redirect } from "next/navigation";
import type { AppError } from "@/lib/core/result";
import { safeNextPath } from "@/lib/auth/routes";
import type { FormState } from "@/lib/auth/form-state";
import { getAccountService } from "@/lib/services/account";
import { validateRegistrationFields } from "@/lib/services/account/validation";

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/** Input names that can show an inline error; others become a form message. */
const INLINE_FIELDS = new Set([
  "email",
  "password",
  "confirmPassword",
  "displayName",
  "profileDetails",
]);

function errorState(
  error: AppError,
  values?: Record<string, string>
): FormState {
  if (error.field && INLINE_FIELDS.has(error.field)) {
    return {
      status: "error",
      fieldErrors: { [error.field]: error.message },
      values,
    };
  }
  return { status: "error", message: error.message, values };
}

// R1.1-R1.3
export async function registerAction(
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  const email = field(formData, "email");
  const password = field(formData, "password");

  const fieldErrors = validateRegistrationFields({ email, password });
  if (Object.keys(fieldErrors).length > 0) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors,
      values: { email },
    };
  }

  const result = await getAccountService().register(email, password);
  if (!result.ok) return errorState(result.error, { email });

  redirect("/");
}

// R1.4-R1.6
export async function signInAction(
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  const email = field(formData, "email");
  const password = field(formData, "password");
  const next = safeNextPath(field(formData, "next"));

  const fieldErrors: Record<string, string> = {};
  if (email.trim().length === 0) fieldErrors.email = "Enter your email address.";
  if (password.length === 0) fieldErrors.password = "Enter your password.";
  if (Object.keys(fieldErrors).length > 0) {
    return { status: "error", fieldErrors, values: { email } };
  }

  const result = await getAccountService().signIn(email, password);
  if (!result.ok) return errorState(result.error, { email });

  redirect(next);
}

// R1.7
export async function signOutAction(): Promise<void> {
  await getAccountService().signOut();
  redirect("/sign-in");
}

// R21.1-R21.2
export async function requestPasswordResetAction(
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  const email = field(formData, "email");
  const result = await getAccountService().requestPasswordReset(email);
  if (!result.ok) return errorState(result.error, { email });
  return { status: "success", message: result.value };
}

// R21.3-R21.5
export async function resetPasswordAction(
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  const code = field(formData, "code");
  const password = field(formData, "password");
  const confirmPassword = field(formData, "confirmPassword");

  if (password !== confirmPassword) {
    return {
      status: "error",
      fieldErrors: { confirmPassword: "Passwords do not match." },
    };
  }

  const result = await getAccountService().resetPassword(code, password);
  if (!result.ok) return errorState(result.error);

  redirect("/sign-in?reset=1");
}

// R21.6-R21.7
export async function updateProfileAction(
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  const displayName = field(formData, "displayName");
  const profileDetails = field(formData, "profileDetails");
  const values = { displayName, profileDetails };

  const result = await getAccountService().updateProfile(displayName, profileDetails);
  if (!result.ok) return errorState(result.error, values);

  return {
    status: "success",
    message: "Profile saved.",
    values: {
      displayName: result.value.displayName,
      profileDetails: result.value.profileDetails,
    },
  };
}

/**
 * Shape returned by auth Server Actions and consumed by their forms via
 * `useFormState`. Passwords are never echoed back in `values` (R1.2: retain
 * entered fields except the password).
 */
export interface FormState {
  status: "idle" | "error" | "success";
  /** Form-level message (not tied to one field). */
  message?: string;
  /** Per-field validation messages keyed by input name. */
  fieldErrors?: Partial<Record<string, string>>;
  /** Previously entered non-secret values, used to refill the form. */
  values?: Partial<Record<string, string>>;
}

export const initialFormState: FormState = { status: "idle" };

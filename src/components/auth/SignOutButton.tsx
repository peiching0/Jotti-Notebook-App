import { signOutAction } from "@/app/(auth)/actions";

/** Posts to the sign-out action, which redirects to the sign-in form (R1.7). */
export function SignOutButton() {
  return (
    <form action={signOutAction}>
      <button type="submit" className="btn-ghost">
        Sign out
      </button>
    </form>
  );
}

import type { Metadata } from "next";
import { RegisterForm } from "@/components/auth/RegisterForm";

export const metadata: Metadata = { title: "Create account – Jotti" };

export default function RegisterPage() {
  return (
    <>
      <h2 className="mb-4 text-xl font-semibold">Create your account</h2>
      <RegisterForm />
    </>
  );
}

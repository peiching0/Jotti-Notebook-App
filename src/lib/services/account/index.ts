/**
 * Request-scoped Account_Service wired to Supabase. Call from Server Actions
 * and Route Handlers only.
 */

import { headers } from "next/headers";
import { createClient, createServiceRoleClient } from "@/lib/supabase/server";
import { createAccountService, type AccountService } from "./service";
import {
  createAuthPort,
  createLoginAttemptStore,
  createProfileStore,
} from "./supabase-ports";

function siteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (configured) return configured.replace(/\/+$/, "");
  const origin = headers().get("origin");
  return origin ?? "http://localhost:3000";
}

export function getAccountService(): AccountService {
  const supabase = createClient();
  return createAccountService({
    auth: createAuthPort(supabase),
    attempts: createLoginAttemptStore(createServiceRoleClient()),
    profiles: createProfileStore(supabase),
    resetRedirectUrl: `${siteUrl()}/reset-password`,
  });
}

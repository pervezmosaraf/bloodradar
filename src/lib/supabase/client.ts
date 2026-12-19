import { createBrowserClient } from "@supabase/ssr";

/**
 * Verifies client-safe public Supabase configuration (never reads SUPABASE_SECRET_KEY).
 * Uses static dot-notation access so Next.js inlines NEXT_PUBLIC_* values at compile time.
 */
export function isSupabaseClientConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  return Boolean(
    url &&
      !url.includes("placeholder") &&
      publishableKey &&
      !publishableKey.includes("placeholder")
  );
}

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "placeholder-publishable-key"
  );
}

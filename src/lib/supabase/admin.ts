import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * Server-only administrative Supabase client using the Secret Key.
 * NEVER import this file in client-side components!
 */
export function getAdminClient() {
  if (typeof window !== "undefined") {
    throw new Error("getAdminClient() must only be called on the server.");
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !secretKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY environment variables."
    );
  }

  return createClient(supabaseUrl, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

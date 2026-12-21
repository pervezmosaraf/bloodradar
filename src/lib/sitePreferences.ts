import { createClient } from "@/lib/supabase/client";
export async function preferences(): Promise<Record<string, string>> {
  try {
    const { data, error } = await createClient().rpc("site_preferences");
    return error ? {} : (data ?? {});
  } catch {
    return {};
  }
}
export async function paused() {
  const config = await preferences();
  return config.registration === "Closed" || config.maintenance === "On";
}

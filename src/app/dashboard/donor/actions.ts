"use server";

import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchDonorAlertsForUser, FetchDonorAlertsResult } from "@/lib/services/donorAlerts";

/**
 * Refreshes active incoming emergency alerts for the authenticated donor
 * via the get_donor_emergency_alerts() SECURITY DEFINER RPC.
 */
export async function getDonorAlertsAction(): Promise<FetchDonorAlertsResult> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      alerts: [],
      completedDonationsCount: 0,
      error: "Authentication required. Please sign in again.",
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || !profile.is_active || !["donor", "admin"].includes(profile.role)) {
    return {
      alerts: [],
      completedDonationsCount: 0,
      error: "Active donor authorization required.",
    };
  }

  const { data: donor, error: donorError } = await supabase
    .from("donors")
    .select("id")
    .eq("profile_id", user.id)
    .maybeSingle();

  if (donorError) {
    return {
      alerts: [],
      completedDonationsCount: 0,
      error: "Unable to read your donor profile right now. Please retry.",
    };
  }

  return fetchDonorAlertsForUser(supabase, donor?.id ?? null);
}

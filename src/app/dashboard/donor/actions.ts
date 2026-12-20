"use server";

import { requireDashboardRole } from "@/lib/auth/server";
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

const outcomes = {
  accepted: "Request accepted. The requester can now contact you.",
  already_accepted: "You have already accepted this request.",
  withdrawn: "Your commitment was released.",
  declined: "Request declined.",
  closed: "This request has closed.",
  full: "All donor places have been filled.",
  unavailable: "This place is no longer available.",
  ineligible: "Your availability or eligibility has changed.",
  busy: "You already have an active commitment.",
};

export async function respondToRequest(requestId: string, action: "accept" | "withdraw" | "decline") {
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId)
    || !["accept", "withdraw", "decline"].includes(action)) {
    return "Invalid response. Refresh the alerts and try again.";
  }
  const client = await createServerSupabaseClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError || !user) return "Sign in again to respond.";
  // RPC derives donor identity from auth.uid() and checks the current match under a row lock.
  const { data, error } = await client.rpc("respond_to_request", {
    p_request_id: requestId,
    p_action: action,
  });
  if (error || typeof data !== "string" || !Object.hasOwn(outcomes, data)) {
    return "Could not confirm your response. Refresh to check the current status.";
  }
  return outcomes[data as keyof typeof outcomes];
}

export async function setBroadcastAvailability(available: boolean): Promise<boolean> {
  if (typeof available !== "boolean") return false;
  const auth = await requireDashboardRole(["donor"]);
  const db = await createServerSupabaseClient();
  // RLS and the cooldown trigger also apply to this session-bound update.
  const { data, error } = await db.from("donors")
    .update({ is_available: available })
    .eq("profile_id", auth.userId)
    .eq("is_demo", false)
    .select("is_available")
    .single();
  return !error && data?.is_available === available;
}

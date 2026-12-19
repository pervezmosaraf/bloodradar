import { createServerSupabaseClient } from "@/lib/supabase/server";
import { BloodGroup } from "@/lib/constants/bloodGroups";

export interface DonorEmergencyAlert {
  response_id: string;
  request_id: string;
  response_status: string;
  blood_group: BloodGroup;
  units_needed: number;
  hospital_name: string;
  address_text: string;
  current_stage: number;
  current_radius_km: number;
  deadline: string;
  distance_km: number;
  created_at: string;
}

export interface FetchDonorAlertsResult {
  alerts: DonorEmergencyAlert[];
  completedDonationsCount: number;
  error: string | null;
}

/**
 * Loads incoming active emergency alerts via the privacy-hardened
 * get_donor_emergency_alerts() RPC and confirmed completed donation counts.
 * Never exposes patient names, patient phone numbers, medical notes, or exact coordinates.
 */
export async function fetchDonorAlertsForUser(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  donorId: string | null
): Promise<FetchDonorAlertsResult> {
  if (!donorId) {
    return {
      alerts: [],
      completedDonationsCount: 0,
      error: null,
    };
  }

  const [alertsRes, historyRes] = await Promise.all([
    supabase.rpc("get_donor_emergency_alerts"),
    supabase
      .from("donation_history")
      .select("id", { count: "exact", head: true })
      .eq("donor_id", donorId),
  ]);

  if (alertsRes.error) {
    return {
      alerts: [],
      completedDonationsCount: historyRes.count ?? 0,
      error: "Unable to load nearby emergency alerts right now. Please retry.",
    };
  }

  const normalized: DonorEmergencyAlert[] = (Array.isArray(alertsRes.data) ? alertsRes.data : []).map(
    (row: any) => ({
      response_id: row.response_id,
      request_id: row.request_id,
      response_status: String(row.response_status ?? "pending"),
      blood_group: row.blood_group as BloodGroup,
      units_needed: Number(row.units_needed ?? 1),
      hospital_name: String(row.hospital_name ?? ""),
      address_text: String(row.address_text ?? ""),
      current_stage: Number(row.current_stage ?? 1),
      current_radius_km: Number(row.current_radius_km ?? 3),
      deadline: row.deadline,
      distance_km: Number(row.distance_km ?? 0.5),
      created_at: row.created_at,
    })
  );

  return {
    alerts: normalized,
    completedDonationsCount: historyRes.error ? 0 : (historyRes.count ?? 0),
    error: null,
  };
}

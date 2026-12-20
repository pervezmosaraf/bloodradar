import { createServerSupabaseClient } from "@/lib/supabase/server";
import { BloodGroup } from "@/lib/constants/bloodGroups";
import { RequestStatus } from "@/types/database.types";

export interface RequesterRequestSummary {
  id: string;
  patient_name: string;
  contact_number: string;
  blood_group: BloodGroup;
  units_needed: number;
  hospital_name: string;
  address_text: string;
  deadline: string;
  current_stage: number;
  current_radius_km: number;
  stage_duration_seconds: number;
  stage_started_at: string;
  next_escalation_at: string | null;
  last_expanded_at: string | null;
  status: RequestStatus;
  single_donor: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
  matched_donors_count: number;
  accepted: { full_name: string; phone: string; blood_group: string }[];
  contactError: boolean;
}

export interface FetchRequesterRequestsResult {
  requests: RequesterRequestSummary[];
  error: string | null;
}

const PHASE7_REQUEST_COLUMNS =
  "id, patient_name, contact_number, blood_group, units_needed, hospital_name, address_text, deadline, current_stage, current_radius_km, stage_duration_seconds, stage_started_at, next_escalation_at, last_expanded_at, status, single_donor, notes, created_at, updated_at, donor_responses(id, status)";

const PHASE6_FALLBACK_COLUMNS =
  "id, patient_name, contact_number, blood_group, units_needed, hospital_name, address_text, deadline, current_stage, current_radius_km, stage_duration_seconds, stage_started_at, status, single_donor, notes, created_at, updated_at, donor_responses(id, status)";

/**
 * Loads the authenticated requester's own emergency requests along with
 * preliminary matched donor counts from donor_responses and cascading
 * stage schedule metadata under database RLS.
 */
export async function fetchRequesterRequestsForUser(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  requesterId: string
): Promise<FetchRequesterRequestsResult> {
  let { data, error } = await supabase
    .from("blood_requests")
    .select(PHASE7_REQUEST_COLUMNS)
    .eq("requester_id", requesterId)
    .order("created_at", { ascending: false });

  // Graceful pre-Stage-D fallback if next_escalation_at / last_expanded_at columns do not exist yet
  if (error && (error.code === "42703" || error.code === "PGRST204" || error.message.includes("next_escalation_at"))) {
    const fallback = await supabase
      .from("blood_requests")
      .select(PHASE6_FALLBACK_COLUMNS)
      .eq("requester_id", requesterId)
      .order("created_at", { ascending: false });
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    return {
      requests: [],
      error: "Unable to load your emergency requests right now. Please retry.",
    };
  }

  const contacts = (data || []).some((r) => ["open", "locked"].includes(r.status))
    ? await supabase.rpc("my_accepted_donors")
    : { data: [], error: null };
  const accepted: { request_id: string; full_name: string; phone: string; blood_group: string }[] =
    Array.isArray(contacts.data) ? contacts.data : [];

  const normalized: RequesterRequestSummary[] = (data || []).map((row: any) => ({
    id: row.id,
    patient_name: row.patient_name,
    contact_number: row.contact_number,
    blood_group: row.blood_group as BloodGroup,
    units_needed: Number(row.units_needed ?? 1),
    hospital_name: row.hospital_name,
    address_text: row.address_text,
    deadline: row.deadline,
    current_stage: Number(row.current_stage ?? 1),
    current_radius_km: Number(row.current_radius_km ?? 3),
    stage_duration_seconds: Number(row.stage_duration_seconds ?? 300),
    stage_started_at: row.stage_started_at ?? row.created_at,
    next_escalation_at: row.next_escalation_at ?? null,
    last_expanded_at: row.last_expanded_at ?? null,
    status: row.status as RequestStatus,
    single_donor: Boolean(row.single_donor),
    notes: row.notes ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    contactError: Boolean(contacts.error),
    accepted: accepted.filter((c) => c.request_id === row.id).map(({ full_name, phone, blood_group }) => ({
      full_name, phone, blood_group,
    })),
    matched_donors_count: Array.isArray(row.donor_responses) ? row.donor_responses.length : 0,
  }));

  return {
    requests: normalized,
    error: null,
  };
}

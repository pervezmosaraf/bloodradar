"use server";

import { revalidatePath } from "next/cache";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { BloodRequestInput, bloodRequestSchema } from "@/lib/validators/request";

export interface EmergencyRequestResultData {
  requestId: string;
  status: string;
  currentStage: number;
  currentRadiusKm: number;
  deadline: string;
  matchedDonorsCount: number;
  isTest: boolean;
  isDuplicate: boolean;
}

export interface CreateEmergencyRequestResult {
  success: boolean;
  error?: string;
  errorCode?: string;
  fieldErrors?: Record<string, string>;
  data?: EmergencyRequestResultData;
}

/**
 * Creates an emergency blood request atomically via the create_emergency_request() RPC.
 * - Requires an active authenticated requester verified from public.profiles
 * - Enforces Zod validation server-side before invoking PostgreSQL
 * - Never inserts directly into public.blood_requests
 */
export async function createEmergencyRequestAction(
  rawInput: BloodRequestInput
): Promise<CreateEmergencyRequestResult> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (
    !supabaseUrl ||
    supabaseUrl.includes("placeholder") ||
    !supabaseKey ||
    supabaseKey.includes("placeholder")
  ) {
    return {
      success: false,
      error: "Request submission is temporarily unavailable. Please try again later.",
    };
  }

  // 1. Strict server-side Zod validation
  const validation = bloodRequestSchema.safeParse(rawInput);
  if (!validation.success) {
    const fieldErrors: Record<string, string> = {};
    validation.error.issues.forEach((err) => {
      const field = err.path[0] as string;
      if (!fieldErrors[field]) {
        fieldErrors[field] = err.message;
      }
    });
    return {
      success: false,
      error: "Please correct the highlighted fields before broadcasting your request.",
      fieldErrors,
    };
  }

  // 2. Verify authenticated session & active requester role from trusted DB record
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      success: false,
      error: "Authentication required. Please sign in with a requester account to broadcast an emergency request.",
      errorCode: "UNAUTHENTICATED",
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return {
      success: false,
      error: "Unable to verify your account status right now. Please try again.",
    };
  }

  if (!profile || !profile.is_active) {
    return {
      success: false,
      error: "Your account must be active to broadcast emergency blood requests.",
      errorCode: "INACTIVE_PROFILE",
    };
  }

  if (profile.role !== "requester") {
    return {
      success: false,
      error: "Only authorized requester accounts may broadcast emergency blood requests.",
      errorCode: "FORBIDDEN_ROLE",
    };
  }

  const parsed = validation.data;

  // 3. Call atomic SECURITY DEFINER PostgreSQL RPC (no direct table insert)
  const { data: rpcRows, error: rpcError } = await supabase.rpc(
    "create_emergency_request",
    {
      p_patient_name: parsed.patientName,
      p_contact_number: parsed.contactNumber,
      p_blood_group: parsed.bloodGroup,
      p_units_needed: parsed.unitsNeeded,
      p_hospital_name: parsed.hospitalName,
      p_address_text: parsed.addressText,
      p_latitude: parsed.latitude,
      p_longitude: parsed.longitude,
      p_idempotency_key: parsed.idempotencyKey,
      p_deadline_hours: parsed.deadlineHours,
      p_single_donor: parsed.singleDonor,
      p_notes: parsed.notes ? parsed.notes : null,
    }
  );

  if (rpcError) {
    const code = rpcError.code || "";
    if (code === "23505") {
      return {
        success: false,
        errorCode: "IDEMPOTENCY_CONFLICT",
        error:
          "This submission token was already used for different request details. Please confirm whether your previous request succeeded or start a fresh submission.",
      };
    }
    if (code === "42501") {
      return {
        success: false,
        errorCode: "FORBIDDEN",
        error: "You are not authorized to broadcast emergency requests.",
      };
    }
    if (code === "22023") {
      return {
        success: false,
        errorCode: "VALIDATION_ERROR",
        error: "One or more submitted fields are outside permitted limits.",
      };
    }
    return {
      success: false,
      error: "Unable to broadcast the emergency request. Please try again.",
    };
  }

  const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  if (!row || !row.request_id) {
    return {
      success: false,
      error: "Emergency request completed without returning a valid request identifier.",
    };
  }

  revalidatePath("/dashboard/requester");
  revalidatePath("/");

  return {
    success: true,
    data: {
      requestId: row.request_id,
      status: row.status,
      currentStage: Number(row.current_stage ?? 1),
      currentRadiusKm: Number(row.current_radius_km ?? 3),
      deadline: row.deadline,
      matchedDonorsCount: Number(row.matched_donors_count ?? 0),
      isTest: Boolean(row.is_test),
      isDuplicate: Boolean(row.is_duplicate),
    },
  };
}

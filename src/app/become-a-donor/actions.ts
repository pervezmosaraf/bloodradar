"use server";

import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  DonorProfileServerInput,
  donorProfileServerSchema,
} from "@/lib/validators/auth";

export interface SaveDonorProfileResult {
  success: boolean;
  sharingUnconfirmed?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
}

/**
 * Server-side authenticated & validated donor profile onboarding action.
 * - Requires an active authenticated Supabase session verified via auth.getUser()
 * - Validates all inputs including required Area / Landmark Note (no fabricated defaults)
 * - Calls complete_donor_onboarding() RPC so cooldown, role & is_test protections stay enforced in PostgreSQL
 */
export async function saveDonorProfile(
  rawInput: DonorProfileServerInput
): Promise<SaveDonorProfileResult> {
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
      error: "Donor registration is temporarily unavailable. Please try again later.",
    };
  }

  // 1. Server-side Zod validation (enforces required addressText, age >= 18, Bangladesh coordinates)
  const validation = donorProfileServerSchema.safeParse(rawInput);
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
      error: "Please correct the highlighted errors in the registration form.",
      fieldErrors,
    };
  }

  // 2. Server-side authentication & trusted DB profile check
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      success: false,
      error: "Authentication required. Please sign in to complete your donor profile.",
    };
  }

  const { data: existingProfile, error: profileReadError } = await supabase
    .from("profiles")
    .select("id, email, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileReadError) {
    return {
      success: false,
      error: "Unable to verify your profile. Please try again.",
    };
  }

  if (!existingProfile || !existingProfile.is_active) {
    return {
      success: false,
      error: "An active user profile is required to register as a donor.",
    };
  }

  const parsed = validation.data;

  // 3. Persist atomically via authenticated, narrowly scoped PostgreSQL RPC
  // (never trusts client-supplied cooldown_ends_at, is_test, or direct profile role overrides)
  const { error: rpcError } = await supabase.rpc("complete_donor_onboarding", {
    p_full_name: parsed.fullName,
    p_phone: parsed.phone,
    p_blood_group: parsed.bloodGroup,
    p_latitude: parsed.latitude,
    p_longitude: parsed.longitude,
    p_address_text: parsed.addressText,
    p_is_available: parsed.isAvailable,
    p_last_donation_date: parsed.lastDonationDate || null,
    p_convert_from_requester: existingProfile.role === "requester",
  });

  if (rpcError) {
    return {
      success: false,
      error: "Your donor details could not be saved. Please check the form and retry.",
    };
  }

  if (parsed.shareDirectoryContact) {
    try {
      const { data, error } = await supabase.rpc("my_directory_sharing", { p_share: true });
      if (error || data !== true) return { success: true, sharingUnconfirmed: true };
    } catch {
      return { success: true, sharingUnconfirmed: true };
    }
  }
  return { success: true };
}

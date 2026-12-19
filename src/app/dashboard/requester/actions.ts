"use server";

import { revalidatePath } from "next/cache";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { RequestStatus } from "@/types/database.types";
import { cancelBloodRequestSchema } from "@/lib/validators/request";
import {
  fetchRequesterRequestsForUser,
  FetchRequesterRequestsResult,
} from "@/lib/services/requesterRequests";

export interface CancelBloodRequestResult {
  success: boolean;
  error?: string;
  data?: {
    requestId: string;
    status: RequestStatus;
  };
}

/**
 * Refreshes the authenticated requester's requests from Supabase without client tampering.
 */
export async function getRequesterRequestsAction(): Promise<FetchRequesterRequestsResult> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      requests: [],
      error: "Authentication required. Please sign in again.",
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || !profile.is_active || profile.role !== "requester") {
    return {
      requests: [],
      error: "Active requester authorization required.",
    };
  }

  return fetchRequesterRequestsForUser(supabase, user.id);
}

/**
 * Cancels an open emergency blood request via the cancel_blood_request() RPC.
 */
export async function cancelBloodRequestAction(
  requestId: string
): Promise<CancelBloodRequestResult> {
  const parsed = cancelBloodRequestSchema.safeParse({ requestId });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || "Invalid request identifier.",
    };
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      success: false,
      error: "Authentication required. Please sign in again.",
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || !profile.is_active || profile.role !== "requester") {
    return {
      success: false,
      error: "Only authorized active requesters can cancel emergency requests.",
    };
  }

  const { data: rpcRows, error: rpcError } = await supabase.rpc("cancel_blood_request", {
    p_request_id: parsed.data.requestId,
  });

  if (rpcError) {
    return {
      success: false,
      error: "Failed to cancel emergency request. Please try again.",
    };
  }

  const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  revalidatePath("/dashboard/requester");
  revalidatePath("/");

  return {
    success: true,
    data: {
      requestId: row?.request_id || parsed.data.requestId,
      status: (row?.status || "cancelled") as RequestStatus,
    },
  };
}

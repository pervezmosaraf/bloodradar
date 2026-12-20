"use server";

import { createServerSupabaseClient } from "@/lib/supabase/server";

export type Donation = {
  response_id: string;
  request_id: string;
  hospital_name: string;
  volunteer: string;
  reported_at: string | null;
  confirmed_at: string | null;
  cooldown_until: string | null;
};

export async function donationProgress(): Promise<Donation[] | null> {
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("my_donation_progress");
  return error ? null : data;
}

export async function recordDonation(id: string, action: "report" | "confirm") {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id) ||
      !["report", "confirm"].includes(action)) return false;
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("record_donation", {
    p_response_id: id, p_action: action,
  });
  return !error && ["reported", "confirmed", "already_reported", "already_confirmed"].includes(data);
}

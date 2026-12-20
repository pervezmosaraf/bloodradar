import { loadInbox } from "../inbox";
import { donationProgress } from "../donations";
import React from "react";
import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchDonorAlertsForUser } from "@/lib/services/donorAlerts";
import { DonorDashboardClient, DonorRecord } from "./DonorDashboardClient";

export const dynamic = "force-dynamic";

export default async function DonorDashboardPage() {
  const auth = await requireDashboardRole(["donor"]);
  const supabase = await createServerSupabaseClient();

  const { data: donor, error: donorError } = await supabase
    .from("donors")
    .select(
      "id, profile_id, blood_group, is_available, address_text, last_donation_date, cooldown_ends_at, is_demo"
    )
    .eq("profile_id", auth.userId)
    .maybeSingle();

  const donorRecord = (donor as DonorRecord | null) ?? null;
  const alertsResult = donorError
    ? { alerts: [], completedDonationsCount: 0, error: null }
    : await fetchDonorAlertsForUser(supabase, donorRecord?.id ?? null);

  const initialNowMs = auth.verifiedAt;
  return (
    <DonorDashboardClient
      initialInbox={await loadInbox()}
      initialProgress={await donationProgress()}
      key={initialNowMs}
      initialNowMs={initialNowMs}
      user={{
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "Volunteer Donor",
      }}
      donorProfile={donorRecord}
      donorError={donorError ? "Unable to load your donor profile. Please retry." : null}
      initialAlerts={alertsResult.alerts}
      initialCompletedCount={alertsResult.completedDonationsCount}
      initialAlertsError={alertsResult.error}
    />
  );
}

import { loadInbox } from "../inbox";
import { donationProgress } from "../donations";
import React from "react";
import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchRequesterRequestsForUser } from "@/lib/services/requesterRequests";
import { RequesterDashboardClient } from "./RequesterDashboardClient";

export const dynamic = "force-dynamic";

export default async function RequesterDashboardPage({
  searchParams,
}: {
  searchParams?: Promise<{ created?: string }>;
}) {
  const auth = await requireDashboardRole(["requester"]);
  const supabase = await createServerSupabaseClient();
  const { requests, error } = await fetchRequesterRequestsForUser(supabase, auth.userId);

  const initialNowMs = auth.verifiedAt;
  return (
    <RequesterDashboardClient
      initialInbox={await loadInbox()}
      initialProgress={await donationProgress()}
      key={initialNowMs}
      initialNowMs={initialNowMs}
      user={{
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "Requester",
      }}
      initialRequests={requests}
      initialError={error}
      newlyCreatedId={(await searchParams)?.created || null}
    />
  );
}

import { createServerSupabaseClient } from "@/lib/supabase/server";

export interface PlatformStats {
  totalDonors: number;
  realDonors: number;
  demoDonors: number;
  activeRequests: number;
  completedDonations: number;
  isDemoData: boolean;
  isDbConnected: boolean;
}

interface StatsRpcRow {
  total_donors: number | string | null;
  real_donors: number | string | null;
  demo_donors: number | string | null;
  active_requests: number | string | null;
  completed_donations: number | string | null;
  has_demo_data: boolean | null;
}

export async function getPlatformStatistics(): Promise<PlatformStats> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  // Fallback state if database credentials are not configured yet
  if (
    !supabaseUrl ||
    supabaseUrl.includes("placeholder") ||
    !supabaseKey ||
    supabaseKey.includes("placeholder")
  ) {
    return {
      totalDonors: 0,
      realDonors: 0,
      demoDonors: 0,
      activeRequests: 0,
      completedDonations: 0,
      isDemoData: false,
      isDbConnected: false,
    };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc("get_platform_statistics");

    if (error) {
      console.error("Platform statistics unavailable.");
      return {
        totalDonors: 0,
        realDonors: 0,
        demoDonors: 0,
        activeRequests: 0,
        completedDonations: 0,
        isDemoData: false,
        isDbConnected: false,
      };
    }

    const row: StatsRpcRow | undefined = Array.isArray(data) ? data[0] : data;

    return {
      totalDonors: Number(row?.total_donors ?? 0),
      realDonors: Number(row?.real_donors ?? 0),
      demoDonors: Number(row?.demo_donors ?? 0),
      activeRequests: Number(row?.active_requests ?? 0),
      completedDonations: Number(row?.completed_donations ?? 0),
      isDemoData: Boolean(row?.has_demo_data),
      isDbConnected: true,
    };
  } catch {
    console.error("Platform statistics unavailable.");
    return {
      totalDonors: 0,
      realDonors: 0,
      demoDonors: 0,
      activeRequests: 0,
      completedDonations: 0,
      isDemoData: false,
      isDbConnected: false,
    };
  }
}

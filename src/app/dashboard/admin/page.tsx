import React from "react";
import { requireDashboardRole } from "@/lib/auth/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { AdminDashboardClient } from "./AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const auth = await requireDashboardRole(["admin"]);

  let totalUsers = 0;
  try {
    const admin = getAdminClient();
    const { count } = await admin
      .from("profiles")
      .select("*", { count: "exact", head: true });
    totalUsers = count ?? 0;
  } catch {
    totalUsers = 0;
  }

  return (
    <AdminDashboardClient
      user={{
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "Administrator",
      }}
      totalUsers={totalUsers}
    />
  );
}

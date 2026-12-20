import React from "react";
import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { AdminDashboardClient } from "./AdminDashboardClient";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const auth = await requireDashboardRole(["admin"]);

  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("admin_overview", { p_page: 0, p_filter: "" });

  return (
    <AdminDashboardClient
      user={{
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "Administrator",
      }}
      initial={error ? null : data}
    />
  );
}

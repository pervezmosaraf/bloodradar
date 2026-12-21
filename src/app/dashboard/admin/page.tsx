import React from "react";
import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { Console } from "./Console";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const auth = await requireDashboardRole(["admin"]);

  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("ops_status");
  if (error || !data?.role) return <main className="p-8">Unable to verify admin access. Sign in again.</main>;

  return (
    <Console
      user={{
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "Administrator",
      }}
      session={data}
    />
  );
}

import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";

async function check() {
  const local = existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")) : {};
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || local.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || local.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key?.startsWith("sb_publishable_") || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) {
    throw new Error("configuration");
  }
  const db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data, error } = await db.rpc("get_platform_statistics");
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row || !["total_donors", "active_requests"].every(k =>
    row[k] != null && Number.isSafeInteger(Number(row[k])) && Number(row[k]) >= 0
  )) throw new Error("statistics");
  console.log("PASS public statistics RPC");
  for (const table of ["profiles", "donors", "blood_requests", "donation_history", "notifications",
    "donor_responses", "contact_messages", "admin_logs", "scheduler_logs"]) {
    const result = await db.from(table).select("id", { head: true }).limit(1);
    if (![401, 403].includes(result.status)) throw new Error("anonymous permission check");
  }
  console.log("PASS anonymous reads denied on nine private tables");
}

check().catch((error: unknown) => {
  const step = error instanceof Error && ["configuration", "statistics", "anonymous permission check"].includes(error.message)
    ? error.message : "connection";
  console.error("Database check failed during " + step + ". Verify the public URL, publishable key and grants.");
  process.exitCode = 1;
});

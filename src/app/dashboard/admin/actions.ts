"use server";

import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { z } from "zod";
import { canReadDeliveryReport } from "@/lib/deliveryAccess";

export async function deliveryReport():Promise<string>{
  await requireDashboardRole(["admin"]);
  const db=await createServerSupabaseClient();
  const {data,error}=await db.rpc("ops_status");
  if (error || !canReadDeliveryReport(data)) return "Not authorized.";
  const token=process.env.BREVO_API_KEY;
  if(!token)return "Delivery reporting is not connected.";
  const res=await fetch("https://api.brevo.com/v3/smtp/statistics/aggregatedReport?days=7",{
    headers:{"api-key":token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)
  });
  if(!res.ok)return "Provider unavailable.";
  const value=await res.json();
  return ["requests","delivered","hardBounces","softBounces","blocked"].map(k=>k+" "+(Number.isFinite(value[k])?value[k]:"—")).join(" · ");
}

export type Overview = {
  test: boolean; profiles: number; suspended: number; active: number; flagged: number;
  worker: null | { time: string; result: string; errors: number; expanded: number; expired: number };
  users: { id: string; role: string; enabled: boolean; managed: boolean }[];
  requests: { id: string; requester_id: string; status: string; stage: number; deadline: string;
    review: string; commitments: number; capacity: number }[];
  logs: { id: string; admin_id: string | null; target_id: string; action: string; reason: string; created_at: string }[];
};

export type DonorReport = {
  total: number; available: number; today: number;
  areas: { area: string; n: number }[];
  entries: { id: string; name: string; phone: string; blood_group: string; created_at: string;
    available: boolean; sharing: boolean; area: string }[];
};

export type IncompleteReport = {
  total: number;
  entries: Pick<DonorReport["entries"][number], "id" | "name" | "phone" | "created_at">[];
};

export async function incompleteReport(page: number): Promise<IncompleteReport | null> {
  await requireDashboardRole(["admin"]);
  if (!Number.isInteger(page) || page < 0 || page > 100000) return null;
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("admin_incomplete_donors", { p_page: page });
  return error ? null : data;
}

export async function donorReport(page: number): Promise<DonorReport | null> {
  await requireDashboardRole(["admin"]);
  if (!Number.isInteger(page) || page < 0 || page > 100000) return null;
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("admin_donors", { p_page: page });
  return error ? null : data;
}

export async function overview(page: number, filter: string): Promise<Overview | null> {
  await requireDashboardRole(["admin"]);
  if (!Number.isInteger(page) || page < 0 || page > 100000 ||
      typeof filter !== "string" || !/^[0-9a-f-]{0,36}$/.test(filter)) return null;
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("admin_overview", { p_page: page, p_filter: filter });
  return error ? null : data;
}

export async function moderate(id: string, action: string, reason: string): Promise<string> {
  await requireDashboardRole(["admin"]);
  const parsed = z.object({
    p_target: z.string().uuid(),
    p_action: z.enum(["flag", "review", "suspend", "reactivate"]),
    p_reason: z.enum(["safety", "duplicate", "policy", "verified", "resolved"]),
  }).safeParse({ p_target: id, p_action: action, p_reason: reason });
  if (!parsed.success) return "invalid";
  const db = await createServerSupabaseClient();
  const { data, error } = await db.rpc("admin_action", parsed.data);
  return error ? "failed" : data;
}

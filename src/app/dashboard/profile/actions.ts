"use server";

import { revalidatePath } from "next/cache";
import { requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { registerSchema } from "@/lib/validators/auth";

export async function saveProfile(owner: string, previous: string, form: FormData) {
  const auth = await requireDashboardRole(["donor", "requester"]);
  if (owner !== auth.userId) return "Your account changed. Reload this page.";
  const parsed = registerSchema.pick({ fullName: true, phone: true }).safeParse({
    fullName: form.get("fullName"), phone: form.get("phone"),
  });
  if (!parsed.success) return parsed.error.issues[0].message;
  const db = await createServerSupabaseClient();
  const { data, error } = await db.from("profiles")
    .update({ full_name: parsed.data.fullName, phone: parsed.data.phone })
    .eq("id", auth.userId).eq("is_active", true).eq("role", auth.profile.role)
    .select("id").maybeSingle();
  if (error || !data) return "Could not save your profile. Check your details and try again.";
  revalidatePath("/dashboard", "layout");
  return "Profile saved.";
}

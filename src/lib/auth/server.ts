import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { Profile, UserRole } from "@/types/database.types";

export interface AuthenticatedContext {
  verifiedAt: number;
  userId: string;
  email: string;
  profile: Profile;
}

export function getDashboardPathForRole(role: UserRole): string {
  if (role === "admin") return "/dashboard/admin";
  if (role === "donor") return "/dashboard/donor";
  return "/dashboard/requester";
}

/**
 * Verifies the active Supabase user server-side (via auth.getUser())
 * and loads their authoritative role from public.profiles.
 * Never trusts client-supplied or user_metadata role claims.
 */
export async function getAuthenticatedProfile(): Promise<AuthenticatedContext | null> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return null;
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, email, full_name, phone, role, is_active, created_at, updated_at")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || !profile.is_active) {
    return null;
  }

  return {
    verifiedAt: Date.now(),
    userId: user.id,
    email: user.email || profile.email,
    profile: profile as Profile,
  };
}

/**
 * Enforces server-side RBAC for protected dashboard pages.
 * - Unauthenticated or inactive users -> /login
 * - Authenticated users lacking an allowed DB role -> redirected to their own dashboard
 */
export async function requireDashboardRole(
  allowedRoles: UserRole[]
): Promise<AuthenticatedContext> {
  const authContext = await getAuthenticatedProfile();

  if (!authContext) {
    redirect("/login");
  }

  if (!allowedRoles.includes(authContext.profile.role)) {
    redirect(getDashboardPathForRole(authContext.profile.role));
  }

  return authContext;
}

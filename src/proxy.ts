import { createServerClient, type SetAllCookies } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function getDashboardRouteForRole(role: string | null | undefined): string {
  if (role === "admin") return "/dashboard/admin";
  if (role === "donor") return "/dashboard/donor";
  return "/dashboard/requester";
}

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseKey || supabaseUrl.includes("placeholder")) {
    return response;
  }

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items: Parameters<SetAllCookies>[0]) {
        for (const { name, value } of items) request.cookies.set(name, value);
        const next = NextResponse.next({ request: { headers: request.headers } });
        for (const cookie of response.cookies.getAll()) next.cookies.set(cookie);
        for (const { name, value, options } of items) next.cookies.set(name, value, options);
        response = next;
      },
    },
  });

  function redirect(url: URL) {
    const target = NextResponse.redirect(url);
    for (const cookie of response.cookies.getAll()) target.cookies.set(cookie);
    return target;
  }

  // Refresh session cookies on SSR requests
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith("/dashboard")) {
    if (!user) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = pathname.startsWith("/dashboard/admin") ? "/admin/login" : "/login";
      return redirect(loginUrl);
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role, is_active")
      .eq("id", user.id)
      .maybeSingle();

    if (!profile || !profile.is_active) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = pathname.startsWith("/dashboard/admin") ? "/admin/login" : "/login";
      return redirect(loginUrl);
    }

    const expectedPath = getDashboardRouteForRole(profile.role);

    if (pathname.startsWith("/dashboard/admin") && profile.role !== "admin") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/admin/login";
      return redirect(redirectUrl);
    }

    if (pathname.startsWith("/dashboard/donor") && profile.role !== "donor") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = expectedPath;
      return redirect(redirectUrl);
    }

    if (pathname.startsWith("/dashboard/requester") && profile.role !== "requester") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = expectedPath;
      return redirect(redirectUrl);
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};

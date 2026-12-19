import { pathToFileURL } from "node:url";

// Refuse a misconfigured Vercel deployment before Next inlines public variables.
// Never include environment values in a build error.
export function validateRelease(env) {
  const raw = env.NEXT_PUBLIC_SUPABASE_URL || "";
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "Set NEXT_PUBLIC_SUPABASE_URL in the target Vercel environment before building.";
  }
  if (url.protocol !== "https:" || url.origin !== raw || url.hostname.includes("placeholder")) {
    return "The Supabase URL must be an HTTPS origin without credentials or a path.";
  }
  if (!/^sb_publishable_[a-zA-Z0-9_.-]+$/.test(key)) {
    return "Set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to the publishable key for this environment.";
  }
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith("NEXT_PUBLIC_") &&
        (/SECRET|SERVICE_ROLE|PRIVATE_KEY|DATABASE_URL|PASSWORD/.test(name) ||
         /sb_secret_|sbp_|postgres(?:ql)?:\/\//i.test(value))) {
      return "A privileged setting was found under NEXT_PUBLIC_. Keep it server-side.";
    }
  }
  if (env.VERCEL_ENV === "production") {
    const ref = env.BLOODRADAR_PRODUCTION_PROJECT_REF;
    if (!/^[a-z]{20}$/.test(ref || "") || raw !== "https://" + ref + ".supabase.co") {
      return "Production requires the exact approved Supabase project origin.";
    }
  }
  return null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const problem = validateRelease(process.env);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
}

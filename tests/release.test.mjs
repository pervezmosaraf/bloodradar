import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRelease } from "../vercel-preflight.mjs";

const preview = {
  VERCEL_ENV: "preview",
  NEXT_PUBLIC_SUPABASE_URL: "https://bhlwpkdmmkhnkimadxsz.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
};

test("configured preview can build without an admin key", () => {
  assert.equal(validateRelease(preview), null);
});
test("an unconfigured release is rejected before static rendering", () => {
  assert.ok(validateRelease({}));
  assert.ok(validateRelease({ ...preview, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "" }));
});
test("an insecure or credential-bearing service URL is rejected", () => {
  for (const url of ["http://example.org", "https://user:pass@example.org", "https://placeholder.supabase.co"]) {
    assert.ok(validateRelease({ ...preview, NEXT_PUBLIC_SUPABASE_URL: url }));
  }
});
test("privileged values cannot be used as a publishable key or another public variable", () => {
  const value = "sb_secret_synthetic";
  for (const name of ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_SECRET_KEY", "NEXT_PUBLIC_EXTRA"]) {
    const error = validateRelease({ ...preview, [name]: value });
    assert.ok(error && !error.includes(value));
  }
});
test("production requires an explicit project pin and exact HTTPS origin", () => {
  const live = { ...preview, VERCEL_ENV: "production" };
  assert.ok(validateRelease(live));
  const approved = { ...live, BLOODRADAR_PRODUCTION_PROJECT_REF: "bhlwpkdmmkhnkimadxsz" };
  assert.equal(validateRelease(approved), null);
  for (const suffix of [".example.org", ":7443", ".", "/"]) {
    assert.ok(validateRelease({ ...approved, NEXT_PUBLIC_SUPABASE_URL: preview.NEXT_PUBLIC_SUPABASE_URL + suffix }));
  }
  assert.ok(validateRelease({ ...approved, BLOODRADAR_PRODUCTION_PROJECT_REF: "a".repeat(20) }));
});

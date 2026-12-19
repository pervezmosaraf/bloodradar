import type { SupabaseClient } from "@supabase/supabase-js";

/** Scheduler history belongs to the worker. Its rows cannot be attributed to a test by time. */
export async function cleanupPhase7Fixtures(
  admin: SupabaseClient,
  requestIds: string[],
  userIds: string[],
  restoreDemo?: () => Promise<void>
): Promise<void> {
  const failures: string[] = [];
  async function attempt(label: string, fn: () => PromiseLike<{ error: unknown } | void>) {
    try {
      const result = await fn();
      if (result?.error) failures.push(label);
    } catch {
      failures.push(label);
    }
  }

  if (restoreDemo) await attempt("restore demo_mode", restoreDemo);
  if (requestIds.length) {
    for (const table of ["notifications", "donor_responses", "blood_requests"]) {
      const key = table === "blood_requests" ? "id" : "request_id";
      await attempt(table, () => admin.from(table).delete().in(key, requestIds));
    }
  }
  if (userIds.length) {
    await attempt("donors", () => admin.from("donors").delete().in("profile_id", userIds));
    for (const id of userIds) {
      await attempt("temporary Auth user", () => admin.auth.admin.deleteUser(id));
    }
  }
  if (failures.length) {
    // Do not mask a prior test exception or report a successful run after failed cleanup.
    console.error("[CLEANUP FAILED]", failures.join(", "));
    process.exitCode = 1;
    return;
  }
  console.log("[CLEANUP] Fixture cleanup finished. Scheduler history retained.");
}

import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanupPhase7Fixtures } from "../scripts/maintenance/phase7-fixtures";

function fakeAdmin(fail = false) {
  const calls: unknown[] = [];
  const admin = {
    from(table: string) {
      calls.push(table);
      return { delete: () => ({
        in(key: string, ids: string[]) {
          calls.push([key, ids]);
          if (fail && table === "donor_responses") throw new Error("connection failure");
          return Promise.resolve({ error: fail && table === "notifications" ? {} : null });
        },
      }) };
    },
    auth: { admin: { deleteUser(id: string) {
      calls.push(["auth", id]);
      return Promise.resolve({ error: null });
    } } },
  } as unknown as SupabaseClient;
  return { admin, calls };
}

test("cleanup targets only IDs owned by this run and never accesses scheduler history", async () => {
  const { admin, calls } = fakeAdmin();
  await cleanupPhase7Fixtures(admin, ["request"], ["user"], async () => { calls.push("restore"); });
  assert.deepEqual(calls, [
    "restore", "notifications", ["request_id", ["request"]], "donor_responses", ["request_id", ["request"]],
    "blood_requests", ["id", ["request"]], "donors", ["profile_id", ["user"]], ["auth", "user"],
  ]);
});

test("empty and partial setups cannot perform a broad delete", async () => {
  const { admin, calls } = fakeAdmin();
  await cleanupPhase7Fixtures(admin, [], []);
  assert.deepEqual(calls, []);
  await cleanupPhase7Fixtures(admin, [], ["first"]);
  assert.deepEqual(calls, ["donors", ["profile_id", ["first"]], ["auth", "first"]]);
});

test("restore and database errors fail the run without skipping remaining cleanup", async (t) => {
  const { admin, calls } = fakeAdmin(true);
  const errors = t.mock.method(console, "error", () => undefined);
  const previousExit = process.exitCode;
  try {
    await cleanupPhase7Fixtures(admin, ["r"], ["a", "b"], async () => { throw new Error("restore"); });
    assert.equal(process.exitCode, 1);
    assert.equal(calls.includes("scheduler_logs"), false);
    assert.deepEqual(calls.slice(-2), [["auth", "a"], ["auth", "b"]]);
    assert.deepEqual(errors.mock.calls[0].arguments, ["[CLEANUP FAILED]", "restore demo_mode, notifications, donor_responses"]);
  } finally {
    process.exitCode = previousExit;
  }
});

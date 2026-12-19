import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { cleanupPhase7Fixtures } from "./maintenance/phase7-fixtures";

function loadEnvLocal(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return {};
  const content = fs.readFileSync(envPath, "utf-8");
  const env: Record<string, string> = {};
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx !== -1) {
      env[trimmed.slice(0, eqIdx).trim()] = trimmed
        .slice(eqIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  });
  return env;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`STAGE F CRON TEST FAILED: ${message}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Synthetic Dhaka South hub (~21 km from Phase 05 donor)
const ORIGIN_LAT = 23.62;
const ORIGIN_LNG = 90.4125;

function offsetPoint(metersEast: number, metersNorth: number): { lat: number; lng: number } {
  const lat = ORIGIN_LAT + metersNorth / 110574;
  const lng = ORIGIN_LNG + metersEast / (111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180));
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

async function createTempUser(
  adminClient: SupabaseClient,
  supabaseUrl: string,
  publishableKey: string,
  createdUserIds: string[],
  opts: { email: string; role: "requester" | "donor"; fullName: string; phone: string }
) {
  const password = `P7Cron!${crypto.randomBytes(10).toString("hex")}`;
  const { data: created, error } = await adminClient.auth.admin.createUser({
    email: opts.email,
    password,
    email_confirm: true,
    user_metadata: { role: opts.role, full_name: opts.fullName, phone: opts.phone },
  });
  assert(!error && created.user, `Failed creating ${opts.email}: ${error?.message}`);
  createdUserIds.push(created.user.id);

  const { error: profErr } = await adminClient
    .from("profiles")
    .update({ is_test: true, is_active: true })
    .eq("id", created.user.id);
  assert(!profErr, `Failed isolating ${opts.email}: ${profErr?.message}`);

  const client = createClient(supabaseUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: signErr } = await client.auth.signInWithPassword({
    email: opts.email,
    password,
  });
  assert(!signErr, `Failed sign in ${opts.email}: ${signErr?.message}`);

  return { id: created.user.id, client };
}

async function main() {
  const validateOnly = process.argv.includes("--validate-local");
  console.log("=== BloodRadar Stage F — Live pg_cron Automated Execution Test ===");

  if (validateOnly) {
    assert(offsetPoint(2000, 0).lat >= 20 && offsetPoint(8500, 0).lng <= 93, "Bounds check");
    console.log("[PASS] Stage F live-cron test script offline check passed.");
    return;
  }

  const env = loadEnvLocal();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (url?.toLowerCase().includes("bhlwpkdmmkhnkimadxsz")) {
    throw new Error("Hosted fixtures are disabled on the designated BloodRadar production project.");
  }
  const pubKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secKey = env.SUPABASE_SECRET_KEY;
  assert(url && pubKey && secKey && url.includes("bhlwpkdmmkhnkimadxsz"), "Invalid .env.local config");

  const admin = createClient(url, secKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Count only new, successful sweeps. Confirm their origin with cron.job_run_details.
  const startWait = Date.now();
  const minCycleIso = new Date(startWait).toISOString();
  let seenCronHeartbeat = false;

  console.log("[WAIT] Checking for live pg_cron heartbeat in public.scheduler_logs (NO manual worker invocation)...");
  while (Date.now() - startWait < 80_000) {
    const { data: logs, error: logErr } = await admin
      .from("scheduler_logs")
      .select("id, outcome, started_at, expired_count, escalated_count, failed_count")
      .eq("job_name", "process_emergency_cascades")
      .eq("batch_limit", 50)
      .eq("outcome", "completed")
      .eq("failed_count", 0)
      .gte("started_at", minCycleIso)
      .order("started_at", { ascending: false })
      .limit(5);
    assert(!logErr, `Failed querying scheduler_logs: ${logErr?.message}`);
    if (logs && logs.length > 0) {
      seenCronHeartbeat = true;
      console.log(`[PASS] Observed live pg_cron scheduler_logs entry: ${JSON.stringify(logs[0])}`);
      break;
    }
    await sleep(5000);
  }
  assert(
    seenCronHeartbeat,
    "No live pg_cron execution observed in public.scheduler_logs within 80s. Ensure repair.ps1 -ActivateCron was executed."
  );

  // 2. Create isolated test fixtures & one 0.25h (15m) adaptive request (Stage1=225s, Stage2=270s, Deadline=900s)
  const tag = `p7cron_${Date.now()}`;
  const createdUserIds: string[] = [];
  const createdRequestIds: string[] = [];
  const testStartIso = new Date().toISOString();
  console.log("[INFO] History check since_utc=" + testStartIso);

  try {
    const reqUser = await createTempUser(admin, url, pubKey, createdUserIds, {
      email: `${tag}_req@example.com`,
      role: "requester",
      fullName: "P7 Cron Req",
      phone: "01744440001",
    });

    const donorCoords = [
      { key: "d2km", bg: "B+", e: 2000, n: 0 },
      { key: "d4km", bg: "O-", e: 0, n: -4200 },
      { key: "d8km", bg: "B-", e: -8500, n: 0 },
    ];
    for (let i = 0; i < donorCoords.length; i++) {
      const sp = donorCoords[i];
      const u = await createTempUser(admin, url, pubKey, createdUserIds, {
        email: `${tag}_${sp.key}@example.com`,
        role: "donor",
        fullName: `P7Cron ${sp.key}`,
        phone: `0174444010${i}`,
      });
      const pt = offsetPoint(sp.e, sp.n);
      const { error: onbErr } = await u.client.rpc("complete_donor_onboarding", {
        p_full_name: `P7Cron ${sp.key}`,
        p_phone: `0174444010${i}`,
        p_blood_group: sp.bg,
        p_latitude: pt.lat,
        p_longitude: pt.lng,
        p_address_text: `${tag} Area ${sp.key}`,
        p_is_available: true,
        p_last_donation_date: null,
        p_convert_from_requester: false,
      });
      assert(!onbErr, `Onboarding failed ${sp.key}: ${onbErr?.message}`);
    }

    const { data: reqRows, error: reqErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "P7 LiveCron Patient",
      p_contact_number: "01788880001",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 LiveCron Hospital",
      p_address_text: "Cron Observation Hub",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: crypto.randomUUID(),
      p_deadline_hours: 0.25,
      p_single_donor: true,
      p_notes: null,
    });
    assert(!reqErr && reqRows?.[0], `Request creation failed: ${reqErr?.message}`);
    const reqId = reqRows[0].request_id as string;
    createdRequestIds.push(reqId);
    assert(reqRows[0].matched_donors_count === 1, "Expected exactly one initial donor");
    const { data: initial, error: initialError } = await admin.from("blood_requests")
      .select("status,current_stage,current_radius_km,stage_duration_seconds,is_test,deadline")
      .eq("id", reqId).single();
    assert(!initialError && initial?.is_test && initial.status === "open" && initial.current_stage === 1
      && Number(initial.current_radius_km) === 3 && initial.stage_duration_seconds === 225,
      "Expected isolated Stage 1 request with adaptive timing");
    console.log("[PASS] Created adaptive test request at Stage 1 (3 km, matches=1)");

    // 3. Observe pure pg_cron transitions (3 km -> 5 km -> 10 km -> expired) WITHOUT calling worker manually
    let reachedStage2 = false;
    let reachedStage3 = false;
    let reachedExpired = false;
    const deadlineWaitLimit = Date.now() + 17 * 60_000;

    while (Date.now() < deadlineWaitLimit) {
      const { data: row, error: rErr } = await admin
        .from("blood_requests")
        .select("status, current_stage, current_radius_km, next_escalation_at, last_expanded_at")
        .eq("id", reqId)
        .single();
      assert(!rErr && row, `Failed reading request state: ${rErr?.message}`);

      if (!reachedStage2 && row.status === "open" && row.current_stage === 2 && Number(row.current_radius_km) === 5) {
        reachedStage2 = true;
        console.log(`[PASS] Live pg_cron auto-expanded to Stage 2 (${row.current_radius_km} km) at ${new Date().toISOString()}`);
      }
      if (!reachedStage3 && row.status === "open" && row.current_stage === 3 && Number(row.current_radius_km) === 10) {
        assert(reachedStage2 && row.next_escalation_at === null, "Missing Stage 2 observation or Stage 3 still scheduled");
        reachedStage3 = true;
        console.log(`[PASS] Live pg_cron auto-expanded to Stage 3 (10 km) at ${new Date().toISOString()}`);
      }
      if (row.status === "expired") {
        assert(reachedStage3 && row.next_escalation_at === null && Date.now() >= Date.parse(initial.deadline),
          "Unexpected terminal state or early expiry");
        reachedExpired = true;
        console.log(`[PASS] Live pg_cron auto-expired request at ${new Date().toISOString()}`);
        break;
      }
      await sleep(15_000);
    }

    assert(reachedStage2, "pg_cron never automatically expanded request to Stage 2 (5 km)");
    assert(reachedStage3, "pg_cron never automatically expanded request to Stage 3 (10 km)");
    assert(reachedExpired, "pg_cron never automatically expired request after 15m deadline");

    const { data: resps } = await admin.from("donor_responses").select("id").eq("request_id", reqId);
    assert((resps?.length || 0) === 3, `Expected 3 unique donor_responses across 3 stages, got ${resps?.length}`);

    const { data: alerts } = await admin
      .from("notifications")
      .select("id")
      .eq("request_id", reqId)
      .eq("type", "emergency_alert");
    assert((alerts?.length || 0) === 3, `Expected 3 deduplicated emergency_alert notifications, got ${alerts?.length}`);

    const { data: cycleLogs, error: cycleError } = await admin
      .from("scheduler_logs")
      .select("outcome, started_at, expired_count, escalated_count, failed_count")
      .eq("job_name", "process_emergency_cascades")
      .eq("batch_limit", 50)
      .gte("started_at", testStartIso)
      .order("started_at", { ascending: true });
    assert(!cycleError && cycleLogs, "Failed reading scheduler history");
    const minutes = new Set(cycleLogs.map((l) => Math.floor(Date.parse(l.started_at) / 60_000)));
    assert(minutes.size >= 12 && cycleLogs.every((l) => l.outcome === "completed" && l.failed_count === 0),
      "Expected at least 12 distinct successful minutes without failures or lock skips");
    assert(cycleLogs.filter((l) => l.escalated_count > 0).length >= 2 && cycleLogs.some((l) => l.expired_count > 0),
      "Expected separate expansion sweeps and a recorded expiration");
    console.log(`[PASS] ${minutes.size} clean worker minutes. Confirm cron.job_run_details independently.`);
  } finally {
    await cleanupPhase7Fixtures(admin, createdRequestIds, createdUserIds);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

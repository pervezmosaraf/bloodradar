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
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Compute approximate offset in lat/lng around Dhaka South origin (23.6200, 90.4125), ~21 km from existing Phase 05 test donor
const ORIGIN_LAT = 23.62;
const ORIGIN_LNG = 90.4125;

function offsetPoint(metersEast: number, metersNorth: number): { lat: number; lng: number } {
  const lat = ORIGIN_LAT + metersNorth / 110574;
  const lng = ORIGIN_LNG + metersEast / (111320 * Math.cos((ORIGIN_LAT * Math.PI) / 180));
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

interface SyntheticUser {
  id: string;
  email: string;
  password: string;
  client: SupabaseClient;
  donorId?: string;
}

async function createTempUser(
  adminClient: SupabaseClient,
  supabaseUrl: string,
  publishableKey: string,
  createdUserIds: string[],
  opts: { email: string; role: "requester" | "donor"; fullName: string; phone: string }
): Promise<SyntheticUser> {
  const password = `P7Host!${crypto.randomBytes(10).toString("hex")}`;
  const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
    email: opts.email,
    password,
    email_confirm: true,
    user_metadata: {
      role: opts.role,
      full_name: opts.fullName,
      phone: opts.phone,
    },
  });

  if (createErr || !created.user) {
    throw new Error(`Failed creating temp user ${opts.email}: ${createErr?.message || "unknown"}`);
  }

  createdUserIds.push(created.user.id);
  // Mark strictly isolated as synthetic test account via service_role update
  const { error: profileErr } = await adminClient
    .from("profiles")
    .update({ is_test: true, is_active: true })
    .eq("id", created.user.id);

  if (profileErr) {
    throw new Error(`Failed marking temp user ${opts.email} is_test: ${profileErr.message}`);
  }

  const client = createClient(supabaseUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { error: signInErr } = await client.auth.signInWithPassword({
    email: opts.email,
    password,
  });

  if (signInErr) {
    throw new Error(`Failed signing in temp user ${opts.email}: ${signInErr.message}`);
  }

  return { id: created.user.id, email: opts.email, password, client };
}

async function run() {
  const args = new Set(process.argv.slice(2));
  const validateLocalOnly = args.has("--validate-local");
  const preflightOnly = args.has("--preflight");
  const withLiveExpiry = args.has("--with-live-expiry");

  console.log("=== BloodRadar Phase 07 Stage E — Hosted Worker Test Package ===");

  if (validateLocalOnly) {
    // Pure offline invariant & geometry validation (zero remote DB writes)
    const p2 = offsetPoint(2000, 0);
    const p4 = offsetPoint(0, -4200);
    const p8 = offsetPoint(-8500, 0);
    const p12 = offsetPoint(0, 12000);
    for (const [label, pt] of [
      ["2km", p2],
      ["4.2km", p4],
      ["8.5km", p8],
      ["12km", p12],
    ] as const) {
      assert(
        pt.lat >= 20.0 && pt.lat <= 27.0 && pt.lng >= 88.0 && pt.lng <= 93.0,
        `Point ${label} outside Bangladesh bounds`
      );
    }
    for (const b of [2, 3, 4, 5, 10, 50, 500]) {
      const cap = Math.max(1, Math.floor(b * 0.2));
      assert(cap >= 1 && b - cap >= 1, `Invalid fairness allocation for batch_limit=${b}`);
    }
    console.log("[PASS] Offline Validation: Coordinate fixtures (Bangladesh bounds) and batch>=2 fairness math verified.");
    return;
  }

  const env = loadEnvLocal();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (url?.toLowerCase().includes("bhlwpkdmmkhnkimadxsz")) {
    throw new Error("Hosted fixtures are disabled on the designated BloodRadar production project.");
  }
  const pubKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secKey = env.SUPABASE_SECRET_KEY;

  assert(url && pubKey && secKey, "Missing Supabase configuration in .env.local");
  assert(
    url.includes("bhlwpkdmmkhnkimadxsz"),
    "Target Supabase URL does not match designated development project bhlwpkdmmkhnkimadxsz"
  );

  const adminClient = createClient(url, secKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const anonClient = createClient(url, pubKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Step 0: Verify Phase 07 Stage D schema is present before touching any fixture
  const { error: colErr } = await adminClient
    .from("blood_requests")
    .select("id, next_escalation_at, last_expanded_at, escalation_failure_count")
    .limit(1);

  if (colErr) {
    console.error("BLOCKED (Stage D Required):", colErr.message);
    console.error("Execute supabase/migrations/20261217000001_cascading_search_phase7.sql first.");
    process.exit(2);
  }

  const { error: logsErr } = await adminClient.from("scheduler_logs").select("id").limit(1);
  if (logsErr) {
    console.error("BLOCKED (scheduler_logs missing):", logsErr.message);
    process.exit(2);
  }

  // Verify pre-test platform stats are clean
  const { data: preStats, error: preStatsErr } = await anonClient.rpc("get_platform_statistics");
  assert(!preStatsErr, `get_platform_statistics failed: ${preStatsErr?.message}`);
  console.log("[PASS] Preflight: Stage D schema, scheduler_logs, and clean platform statistics verified");

  if (preflightOnly) {
    console.log("Preflight validation complete (--preflight). No synthetic records created.");
    return;
  }

  const runTag = `p7host_${Date.now()}`;
  const createdUserIds: string[] = [];
  const createdRequestIds: string[] = [];
  let restoreDemo: (() => Promise<void>) | undefined;

  try {
    // Capture original demo_mode setting
    const { data: dmRow, error: dmReadErr } = await adminClient
      .from("system_settings")
      .select("value")
      .eq("key", "demo_mode")
      .single();
    assert(!dmReadErr && dmRow, `Failed reading demo_mode: ${dmReadErr?.message}`);
    const originalDemoMode = dmRow.value as Record<string, unknown>;
    assert(originalDemoMode?.enabled === false, "Expected demo mode to be off before Stage E");

    // 1. Create synthetic test users & donors (never touching Phase 05 fixtures)
    const reqUser = await createTempUser(adminClient, url, pubKey, createdUserIds, {
      email: `${runTag}_req@example.com`,
      role: "requester",
      fullName: "P7 Host Req",
      phone: "01711110001",
    });

    const donorSpecs = [
      { key: "d2km", bg: "B+", east: 2000, north: 0, avail: true, lastDonation: null as string | null },
      { key: "d4km", bg: "O-", east: 0, north: -4200, avail: true, lastDonation: null as string | null },
      { key: "d8km", bg: "B-", east: -8500, north: 0, avail: true, lastDonation: null as string | null },
      { key: "d12km", bg: "B+", east: 0, north: 12000, avail: true, lastDonation: null as string | null },
      { key: "dIncompat", bg: "A+", east: 1500, north: 500, avail: true, lastDonation: null as string | null },
      { key: "dUnavail", bg: "B+", east: -1500, north: 500, avail: false, lastDonation: null as string | null },
      {
        key: "dCooldown",
        bg: "B+",
        east: 500,
        north: -1500,
        avail: true,
        lastDonation: new Date(Date.now() - 10 * 86400_000).toISOString().slice(0, 10),
      },
    ];

    const donors: Record<string, SyntheticUser> = {};
    for (let i = 0; i < donorSpecs.length; i++) {
      const spec = donorSpecs[i];
      const u = await createTempUser(adminClient, url, pubKey, createdUserIds, {
        email: `${runTag}_${spec.key}@example.com`,
        role: "donor",
        fullName: `P7 ${spec.key}`,
        phone: `017111101${String(i).padStart(2, "0")}`,
      });

      const pt = offsetPoint(spec.east, spec.north);
      const { error: onbErr } = await u.client.rpc("complete_donor_onboarding", {
        p_full_name: `P7 ${spec.key}`,
        p_phone: `017111101${String(i).padStart(2, "0")}`,
        p_blood_group: spec.bg,
        p_latitude: pt.lat,
        p_longitude: pt.lng,
        p_address_text: `${runTag} Area ${spec.key}`,
        p_is_available: spec.avail,
        p_last_donation_date: spec.lastDonation,
        p_convert_from_requester: false,
      });
      assert(!onbErr, `Donor onboarding failed for ${spec.key}: ${onbErr?.message}`);

      const { data: dRow, error: dReadErr } = await adminClient
        .from("donors")
        .select("id, is_test")
        .eq("profile_id", u.id)
        .single();
      assert(!dReadErr && dRow?.is_test === true, `Donor ${spec.key} missing or not marked is_test=true`);
      u.donorId = dRow.id;
      donors[spec.key] = u;
    }
    console.log("[PASS] Setup: Created 1 requester + 7 isolated is_test=true donors around synthetic test hub");

    // 2. Security & batch limit assertions
    const { error: anonExecErr } = await anonClient.rpc("process_emergency_cascades", { p_batch_limit: 50 });
    assert(Boolean(anonExecErr), "anon must NOT execute process_emergency_cascades");

    const { error: reqExecErr } = await reqUser.client.rpc("process_emergency_cascades", { p_batch_limit: 50 });
    assert(Boolean(reqExecErr), "authenticated requester must NOT execute process_emergency_cascades");

    const { error: donExecErr } = await donors.d2km.client.rpc("process_emergency_cascades", { p_batch_limit: 50 });
    assert(Boolean(donExecErr), "authenticated donor must NOT execute process_emergency_cascades");

    const { error: crossAlertErr } = await reqUser.client.rpc("get_donor_emergency_alerts");
    assert(Boolean(crossAlertErr), "requester must NOT call get_donor_emergency_alerts");

    const { error: batch1Err } = await adminClient.rpc("process_emergency_cascades", { p_batch_limit: 1 });
    assert(batch1Err?.code === "22023", `p_batch_limit=1 must fail with 22023, got ${batch1Err?.code}`);

    const { error: batch501Err } = await adminClient.rpc("process_emergency_cascades", { p_batch_limit: 501 });
    assert(batch501Err?.code === "22023", `p_batch_limit=501 must fail with 22023, got ${batch501Err?.code}`);

    // Verify direct donor cooldown tampering is rejected via trigger (42501)
    const { error: donorTamperErr } = await donors.d2km.client
      .from("donors")
      .update({ cooldown_ends_at: null, last_donation_date: "2020-01-01" })
      .eq("id", donors.d2km.donorId!);
    assert(Boolean(donorTamperErr), "Direct donor cooldown_ends_at tampering must be denied");

    // Verify direct blood_requests insert is blocked for authenticated requester
    const { error: directInsertErr } = await reqUser.client.from("blood_requests").insert({
      requester_id: reqUser.id,
      patient_name: "Bypass Attempt",
      contact_number: "01799990099",
      blood_group: "B+",
      units_needed: 1,
      hospital_name: "Bypass Hospital",
      address_text: "Bypass Street",
    });
    assert(Boolean(directInsertErr), "Direct blood_requests INSERT bypass must be denied");
    console.log("[PASS] Security & Bounds: Non-privileged RPCs, direct tampering/bypass blocked; batch limits 1 & 501 rejected");

    // 3. Adaptive short-deadline check (demo_mode=false) + idempotency + optional 15m live expiry request
    const adaptKey = crypto.randomUUID();
    const { data: adaptRows, error: adaptErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "P7 Adaptive Test",
      p_contact_number: "01799990001",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 Adaptive Hospital",
      p_address_text: "Sector Test Block",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: adaptKey,
      p_deadline_hours: 0.25,
      p_single_donor: true,
      p_notes: "PRIVATE-NOTE-DO-NOT-LEAK",
    });
    assert(!adaptErr && Array.isArray(adaptRows) && adaptRows[0], `Adaptive create failed: ${adaptErr?.message}`);
    const adaptReqId = adaptRows[0].request_id as string;
    createdRequestIds.push(adaptReqId);

    // Idempotent replay with same key & payload returns same request_id
    const { data: replayRows, error: replayErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "P7 Adaptive Test",
      p_contact_number: "01799990001",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 Adaptive Hospital",
      p_address_text: "Sector Test Block",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: adaptKey,
      p_deadline_hours: 0.25,
      p_single_donor: true,
      p_notes: "PRIVATE-NOTE-DO-NOT-LEAK",
    });
    assert(!replayErr && replayRows?.[0]?.request_id === adaptReqId && replayRows?.[0]?.is_duplicate === true, "Idempotent replay mismatch");

    // Idempotency payload conflict must fail with 23505
    const { error: conflictErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "Modified Patient Name",
      p_contact_number: "01799990001",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 Adaptive Hospital",
      p_address_text: "Sector Test Block",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: adaptKey,
      p_deadline_hours: 0.25,
      p_single_donor: true,
      p_notes: "PRIVATE-NOTE-DO-NOT-LEAK",
    });
    assert(conflictErr?.code === "23505", `Idempotency conflict must return 23505, got ${conflictErr?.code}`);

    const { data: adaptDb } = await adminClient
      .from("blood_requests")
      .select("stage_duration_seconds, current_stage, current_radius_km, is_test")
      .eq("id", adaptReqId)
      .single();
    assert(adaptDb?.stage_duration_seconds === 225, `Expected 225s Stage 1 duration, got ${adaptDb?.stage_duration_seconds}`);
    assert(adaptDb?.is_test === true, "Adaptive request must inherit is_test=true");

    // Verify patient PII isolation via get_donor_emergency_alerts
    const { data: alertsBeforeCancel, error: alertErr } = await donors.d2km.client.rpc("get_donor_emergency_alerts");
    assert(!alertErr && Array.isArray(alertsBeforeCancel), `Alert RPC failed: ${alertErr?.message}`);
    const matchedAlert = alertsBeforeCancel.find((a: any) => a.request_id === adaptReqId);
    assert(matchedAlert, "d2km must see adaptive request alert at Stage 1 (2 km <= 3 km)");
    assert(!("patient_name" in matchedAlert) && !("contact_number" in matchedAlert) && !("notes" in matchedAlert), "PII fields leaked in get_donor_emergency_alerts");

    // Always test dedicated Cancellation + alert suppression (even when --with-live-expiry is enabled)
    const { data: cancelCreate, error: cancelCreateErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "P7 Cancel Test",
      p_contact_number: "01799990009",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 Cancel Hospital",
      p_address_text: "Sector Cancel Block",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: crypto.randomUUID(),
      p_deadline_hours: 1,
      p_single_donor: true,
      p_notes: null,
    });
    assert(!cancelCreateErr && cancelCreate?.[0], `Cancel fixture create failed: ${cancelCreateErr?.message}`);
    const cancelReqId = cancelCreate[0].request_id as string;
    createdRequestIds.push(cancelReqId);

    const { data: cancelRes, error: cancelErr } = await reqUser.client.rpc("cancel_blood_request", {
      p_request_id: cancelReqId,
    });
    assert(!cancelErr && cancelRes?.[0]?.status === "cancelled", `Cancel failed: ${cancelErr?.message}`);

    // Direct tampering against cancelled blood_request must fail (42501 trigger)
    const { error: reqTamperErr } = await adminClient
      .from("blood_requests")
      .update({ status: "open" })
      .eq("id", cancelReqId);
    assert(Boolean(reqTamperErr), "Protected lifecycle trigger must block reopening cancelled request");

    const { data: alertsAfterCancel } = await donors.d2km.client.rpc("get_donor_emergency_alerts");
    assert(!alertsAfterCancel?.some((a: any) => a.request_id === cancelReqId), "Cancelled request still visible in donor alerts");
    console.log("[PASS] Adaptive Timing (225s), Idempotency Replay/Conflict, PII Redaction, & Cancellation Alert Suppression verified");

    if (!withLiveExpiry) {
      const { error: cleanAdaptCancelErr } = await reqUser.client.rpc("cancel_blood_request", { p_request_id: adaptReqId });
      assert(!cleanAdaptCancelErr, `Cancelling unused adaptReqId failed: ${cleanAdaptCancelErr?.message}`);
    } else {
      console.log("[INFO] Keeping adaptive 0.25h request open for live 15-minute expiration check (--with-live-expiry)");
    }

    // 4. Enable test-only demo_mode (10s stages) for Stage 1 -> Stage 2 -> Stage 3 cascading + concurrency
    const testMode = { enabled: true, stage_duration_sec: 10 };
    restoreDemo = async () => {
      const result = await adminClient.from("system_settings")
        .update({ value: originalDemoMode }).eq("key", "demo_mode")
        .eq("value", JSON.stringify(testMode)).select("key").single();
      assert(!result.error && result.data, "Could not restore demo_mode or it changed concurrently");
    };
    const { error: dmOnErr } = await adminClient
      .from("system_settings")
      .update({ value: testMode }).eq("key", "demo_mode")
      .eq("value", JSON.stringify(originalDemoMode)).select("key").single();
    assert(!dmOnErr, `Failed enabling test-only demo_mode: ${dmOnErr?.message}`);

    const cascadeKey = crypto.randomUUID();
    const { data: cRows, error: cErr } = await reqUser.client.rpc("create_emergency_request", {
      p_patient_name: "P7 Cascade Patient",
      p_contact_number: "01799990002",
      p_blood_group: "B+",
      p_units_needed: 1,
      p_hospital_name: "P7 Cascade Center",
      p_address_text: "Sector Test Hub",
      p_latitude: ORIGIN_LAT,
      p_longitude: ORIGIN_LNG,
      p_idempotency_key: cascadeKey,
      p_deadline_hours: 1,
      p_single_donor: true,
      p_notes: null,
    });
    assert(!cErr && cRows?.[0], `Cascade request creation failed: ${cErr?.message}`);
    const cascadeReqId = cRows[0].request_id as string;
    createdRequestIds.push(cascadeReqId);
    assert(cRows[0].matched_donors_count === 1, `Expected 1 initial Stage 1 match, got ${cRows[0].matched_donors_count}`);

    // Stage 1 -> Stage 2 (wait 11.5s, trigger 6 concurrent workers over separate HTTPS calls)
    console.log("[WAIT] Waiting 11.5s for Stage 1 (10s) -> Stage 2 transition...");
    await sleep(11_500);

    const concurrentRuns = await Promise.all(
      Array.from({ length: 6 }, () => adminClient.rpc("process_emergency_cascades", { p_batch_limit: 50 }))
    );
    for (const r of concurrentRuns) {
      assert(!r.error, `Concurrent worker call failed: ${r.error?.message}`);
    }
    const outcomes = concurrentRuns.map((r) => r.data?.[0]?.outcome as string);
    const totalEscalated = concurrentRuns.reduce((sum, r) => sum + Number(r.data?.[0]?.escalated_count ?? 0), 0);
    const skippedCount = outcomes.filter((o) => o === "skipped_locked").length;
    for (const o of outcomes) {
      assert(o === "completed" || o === "skipped_locked", `Unexpected concurrent worker outcome: ${o}`);
    }
    assert(
      totalEscalated === 1,
      `Concurrent burst must escalate Stage 1->2 strictly once (totalEscalated=${totalEscalated}, outcomes=${JSON.stringify(outcomes)})`
    );
    console.log(`[PASS] Concurrency Burst (6 workers): skipped_locked=${skippedCount}, totalEscalated=${totalEscalated}, outcomes=${JSON.stringify(outcomes)}`);

    const { data: st2Req } = await adminClient
      .from("blood_requests")
      .select("current_stage, current_radius_km, next_escalation_at")
      .eq("id", cascadeReqId)
      .single();
    assert(st2Req?.current_stage === 2 && Number(st2Req.current_radius_km) === 5, `Expected Stage 2 (5 km), got ${JSON.stringify(st2Req)}`);

    const { data: st2Resp } = await adminClient
      .from("donor_responses")
      .select("donor_id")
      .eq("request_id", cascadeReqId);
    const st2Ids = (st2Resp || []).map((r: any) => r.donor_id);
    assert(st2Ids.length === 2 && st2Ids.includes(donors.d2km.donorId) && st2Ids.includes(donors.d4km.donorId), "Stage 2 must match d2km + d4km only");

    // Stage 2 -> Stage 3 (wait 11.5s)
    console.log("[WAIT] Waiting 11.5s for Stage 2 (10s) -> Stage 3 transition...");
    await sleep(11_500);

    const { data: w3Data, error: w3Err } = await adminClient.rpc("process_emergency_cascades", { p_batch_limit: 2 });
    assert(!w3Err && w3Data?.[0]?.outcome === "completed", `Stage 3 escalation (batch=2) failed: ${w3Err?.message}`);

    const { data: st3Req } = await adminClient
      .from("blood_requests")
      .select("current_stage, current_radius_km, next_escalation_at")
      .eq("id", cascadeReqId)
      .single();
    assert(st3Req?.current_stage === 3 && Number(st3Req.current_radius_km) === 10 && st3Req.next_escalation_at === null, "Stage 3 must reach 10 km with next_escalation_at=NULL");

    const { data: st3Resp } = await adminClient
      .from("donor_responses")
      .select("donor_id")
      .eq("request_id", cascadeReqId);
    const st3Ids = (st3Resp || []).map((r: any) => r.donor_id);
    assert(
      st3Ids.length === 3 && st3Ids.includes(donors.d8km.donorId) && !st3Ids.includes(donors.d12km.donorId),
      `Stage 3 must match 3 donors (d2km,d4km,d8km) and exclude d12km/incompat/unavail/cooldown, got ${st3Ids.length}`
    );

    // Verify zero duplicate emergency_alert notifications per donor for cascadeReqId
    const { data: notifs } = await adminClient
      .from("notifications")
      .select("user_id, type")
      .eq("request_id", cascadeReqId)
      .eq("type", "emergency_alert");
    const uniqueNotifUsers = new Set((notifs || []).map((n: any) => n.user_id));
    assert((notifs?.length || 0) === 3 && uniqueNotifUsers.size === 3, `Expected 3 deduplicated donor alerts, got ${notifs?.length}`);

    // Restore demo_mode=false immediately after cascading steps
    await restoreDemo();
    restoreDemo = undefined;

    // Verify no expansion beyond 10 km on subsequent sweep
    const { data: extraRun, error: extraErr } = await adminClient.rpc("process_emergency_cascades", { p_batch_limit: 50 });
    assert(!extraErr, `Post-Stage-3 sweep failed: ${extraErr?.message}`);
    const { data: afterExtraReq } = await adminClient
      .from("blood_requests")
      .select("current_stage, current_radius_km, escalation_failure_count, escalation_retry_after")
      .eq("id", cascadeReqId)
      .single();
    assert(
      afterExtraReq?.current_stage === 3 &&
        Number(afterExtraReq?.current_radius_km) === 10 &&
        afterExtraReq?.escalation_failure_count === 0 &&
        afterExtraReq?.escalation_retry_after === null,
      "Stage 3 request must remain capped at 10 km with zero retry debt"
    );

    // Verify DB-level duplicate donor_responses and duplicate emergency_alert constraints reject dupes (23505)
    const { error: dupRespErr } = await adminClient.from("donor_responses").insert({
      request_id: cascadeReqId,
      donor_id: donors.d2km.donorId!,
      status: "pending",
    });
    assert(dupRespErr?.code === "23505", `Expected uq_request_donor_response 23505, got ${dupRespErr?.code}`);

    const { error: dupNotifErr } = await adminClient.from("notifications").insert({
      user_id: donors.d2km.id,
      request_id: cascadeReqId,
      title: "Duplicate Probe",
      message: "Must reject duplicate emergency_alert",
      type: "emergency_alert",
      is_read: false,
    });
    assert(dupNotifErr?.code === "23505", `Expected uq_notifications_donor_emergency_once 23505, got ${dupNotifErr?.code}`);
    console.log("[PASS] Cascading 3->5->10 km, Max-Radius Cap, Unique Duplicate Constraints (23505), & Advisory Lock verified");

    // Verify public stats NEVER include isolated test requests/donors
    const { data: midStats } = await anonClient.rpc("get_platform_statistics");
    assert(
      JSON.stringify(midStats) === JSON.stringify(preStats),
      `Platform stats changed unexpectedly during synthetic test: ${JSON.stringify(midStats)}`
    );
    console.log("[PASS] Isolation: Platform statistics unchanged during synthetic test activity");

    if (withLiveExpiry) {
      const { data: expInfo } = await adminClient.from("blood_requests").select("deadline").eq("id", adaptReqId).single();
      const waitMs = Math.max(0, new Date(expInfo!.deadline).getTime() - Date.now() + 3000);
      console.log(`[WAIT] Waiting ${Math.ceil(waitMs / 1000)}s for real 15-minute deadline expiration...`);
      await sleep(waitMs);
      const { data: expRun, error: expRunErr } = await adminClient.rpc("process_emergency_cascades", { p_batch_limit: 50 });
      assert(!expRunErr && expRun?.[0]?.expired_count >= 1, `Live expiry sweep failed: ${expRunErr?.message}`);
      const { data: postExp } = await adminClient
        .from("blood_requests")
        .select("status, next_escalation_at, expiry_failure_count, expiry_retry_after")
        .eq("id", adaptReqId)
        .single();
      assert(
        postExp?.status === "expired" &&
          postExp.next_escalation_at === null &&
          postExp.expiry_failure_count === 0 &&
          postExp.expiry_retry_after === null,
        `Expected clean expired status, got ${JSON.stringify(postExp)}`
      );

      const { data: alertsAfterExp } = await donors.d2km.client.rpc("get_donor_emergency_alerts");
      assert(!alertsAfterExp?.some((a: any) => a.request_id === adaptReqId), "Expired request still visible in donor alerts");

      const { data: unreadExpAlerts } = await adminClient
        .from("notifications")
        .select("id")
        .eq("request_id", adaptReqId)
        .in("type", ["emergency_alert", "stage_expansion"])
        .eq("is_read", false);
      assert((unreadExpAlerts?.length || 0) === 0, "Stale unread donor alerts must be marked read upon expiry");

      const { data: expNotifs } = await adminClient
        .from("notifications")
        .select("id, type")
        .eq("request_id", adaptReqId)
        .eq("user_id", donors.d2km.id)
        .eq("type", "request_expired");
      assert((expNotifs?.length || 0) >= 1, "Notified donor d2km must receive request_expired notification");
      console.log("[PASS] Live 15-Minute Expiration, Donor Expiry Notification, & Alert Retirement verified");
    }
  } finally {
    await cleanupPhase7Fixtures(adminClient, createdRequestIds, createdUserIds, restoreDemo);
  }
}

run().catch((err) => {
  console.error("STAGE E TEST FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});

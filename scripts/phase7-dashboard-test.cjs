/* Stage G/H. Only run against the approved, idle development project.
 * --probe checks refresh, error recovery, layout and cancellation.
 * --cycle adds the real 15-minute schedule, all radii and the deadline boundary.
 * Use tsx, a current local production build, installed Chrome and playwright-core.
 * See docs/SCHEDULER.md. No password, token or storage state is persisted. */
const full = process.argv.includes("--cycle"),
  probe = process.argv.includes("--probe");
if (full === probe) {
  console.error("Choose --probe or --cycle on the development project.");
  process.exit(2);
}
const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const root = process.cwd(),
  local = require("node:module").createRequire(path.join(root, "package.json"));
const { createClient } = local("@supabase/supabase-js");
const { cleanupPhase7Fixtures } = local("./scripts/maintenance/phase7-fixtures.ts");
const host = "http://localhost:3417",
  origin = "https://bhlwpkdmmkhnkimadxsz.supabase.co";
const testEnvFile = process.env.BLOODRADAR_TEST_ENV_FILE || ".env.local";
const readConfig = () => require("node:util").parseEnv(fs.readFileSync(testEnvFile, "utf8"));
const config = readConfig();
  if (config.NEXT_PUBLIC_SUPABASE_URL?.toLowerCase().includes("bhlwpkdmmkhnkimadxsz")) {
    throw new Error("Hosted fixtures are disabled on the designated BloodRadar production project.");
  }
const stamp = Date.now(),
  report = path.join(process.env.BLOODRADAR_TEST_OUTPUT || require("node:os").tmpdir(), "run-" + stamp);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const requestIds = [],
  userIds = [],
  users = [],
  results = [],
  pages = [],
  failures = [];
// Successful requests and assertions are summarized without response bodies.
let browser,
  server,
  baseline,
  admin,
  where = "local setup",
  startedAt;
function log(...args) {
  console.log(new Date().toISOString().slice(11, 19), ...args);
}
function check(test, name) {
  results.push({ name, pass: !!test });
  if (!test) {
    log("FAIL", name);
    failures.push(name);
  }
}
function ensure(condition, name) {
  if (!condition) throw Object.assign(new Error("Gate failed"), { safe: name });
}
async function read(promise, label) {
  const r = await promise;
  ensure(
    !r.error,
    label +
      " " +
      String(r.error?.code || "failed")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 30),
  );
  return r.data;
}
async function until(predicate, ms = 25000, interval = 450) {
  const until = Date.now() + ms;
  do {
    if (await predicate()) return true;
    await sleep(interval);
  } while (Date.now() < until);
  return false;
}
function client(key) {
  return createClient(origin, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
async function baselineState() {
  const [profiles, donors, requests, responses, alerts, settings] = await Promise.all([
    read(admin.from("profiles").select("id,role,is_test,is_active").order("id"), "profiles"),
    read(admin.from("donors").select("id").order("id"), "donors"),
    read(admin.from("blood_requests").select("id"), "requests"),
    read(admin.from("donor_responses").select("id"), "responses"),
    read(admin.from("notifications").select("id"), "alerts"),
    read(admin.from("system_settings").select("value").eq("key", "demo_mode").single(), "mode"),
  ]);
  return { profiles, donors, requests, responses, alerts, demo: settings.value.enabled };
}
// Register each ID before the next operation so a partial setup can be undone.
async function createActor(role, index) {
  where = "create " + role + index;
  const phone = "01774612" + String((stamp + index) % 1000).padStart(3, "0"),
    fullName = role === "requester" ? "Test Requester" : "Test Donor " + String.fromCharCode(64 + index);
  const email = "p7ui_" + stamp + "_" + index + "@example.com";
  const password = randomBytes(24).toString("base64url") + "aA7!";
  const data = await read(
    admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { role, full_name: fullName, phone },
    }),
    "test account creation",
  );
  userIds.push(data.user.id);
  const profile = await read(
    admin
      .from("profiles")
      .update({ is_test: true, is_active: true })
      .eq("id", data.user.id)
      .select("role,is_test")
      .single(),
    "test isolation",
  );
  ensure(profile.is_test && profile.role === role, "profile role");
  const db = client(config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  await read(db.auth.signInWithPassword({ email, password }), "fixture sign-in");
  if (role === "donor" && index === (full ? 3 : 1)) {
    await onboardViaForm({ email, password, fullName, phone, id: data.user.id, index });
  } else if (role === "donor") {
    const d = [0, 2000, 4200, 8500][index];
    await read(
      db.rpc("complete_donor_onboarding", {
        p_full_name: fullName,
        p_phone: phone,
        p_blood_group: ["", "B+", "O-", "B-"][index],
        p_latitude: 23.62 + d / 110574,
        p_longitude: 90.4125,
        p_address_text: "Test district " + index,
        p_is_available: true,
        p_last_donation_date: null,
        p_convert_from_requester: false,
      }),
      "test onboarding",
    );
  }
  const user = { db, role, index, email, password, fullName };
  users.push(user);
  return user;
}
// Exercise the actual form on an already confirmed disposable account.
// No email is sent. The browser receives a synthetic coordinate only.
async function onboardViaForm({ email, password, fullName, phone, id, index }) {
  where = "mobile donor registration";
  const group = index === 1 ? "B+" : "B-";
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    timezoneId: "Asia/Dhaka",
    geolocation: { latitude: 23.62 + (index === 1 ? 2000 : 8500) / 110574, longitude: 90.4125 },
    serviceWorkers: "block",
  });
  await context.grantPermissions(["geolocation"], { origin: host });
  const p = await context.newPage();
  p.setDefaultTimeout(16000);
  let signups = 0,
    errors = 0;
  p.on("pageerror", () => errors++);
  await p.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin === origin && u.pathname.includes("/auth/v1/signup")) {
      signups++;
      return route.abort();
    }
    if ([origin, host].includes(u.origin)) return route.continue();
    return route.abort();
  });
  try {
    await p.goto(host + "/login", { waitUntil: "networkidle" });
    await p.locator("input[type=email]").fill(email);
    await p.locator("input[type=password]").fill(password);
    await p.locator("button[type=submit]").click();
    await p.waitForURL(host + "/dashboard/donor", { waitUntil: "domcontentloaded" });
    await p.getByText("Profile Incomplete", { exact: true }).waitFor();
    await p.goto(host + "/become-a-donor", { waitUntil: "domcontentloaded" });
    await button(p, "Use My Current Location").waitFor();
    check(
      !/Database Connection Required|\.env\.local|Anon Key|PostGIS/i.test(await body(p)),
      "donor registration copy",
    );
    await p.getByPlaceholder("e.g. Shakil Hossain").fill(fullName);
    await p.locator("form select").selectOption(group);
    await p.getByPlaceholder("01712345678").fill(phone);
    await p.locator("form input[type=email]").fill(email);
    await p.locator("form input[type=password]").fill(password);
    await p.locator("form input[type=date]").first().fill("1996-02-10");
    await p.locator("form input[type=checkbox]").nth(0).check();
    await p.locator("form input[type=checkbox]").nth(1).check();
    await button(p, "Use My Current Location").click();
    await p
      .getByText(/Location selected:/)
      .first()
      .waitFor();
    await p.getByPlaceholder(/Near Dhanmondi/).fill("Test district " + index);
    await p.locator("form button[type=submit]").click();
    ensure(await until(() => p.url().startsWith(host + "/dashboard/donor"), 20000), "registration redirect");
    await p.getByText("Blood Group: " + group, { exact: true }).waitFor();
    const donor = await read(
      admin.from("donors").select("blood_group,is_available").eq("profile_id", id).single(),
      "registered donor",
    );
    ensure(donor.blood_group === group && donor.is_available, "registration persisted");
    check(errors === 0 && signups === 0, "mobile donor form saved without browser errors or signup mail");
    log("Verified mobile donor save and authenticated redirect");
  } finally {
    await context.close();
  }
}
const privateFields = ["Example Recipient", "01777779991", "Test note private"];
async function createRequest(requester, label, long = false) {
  where = "request form " + requester.size;
  const { context } = requester;
  await context.grantPermissions(["geolocation"], { origin: host });
  await context.setGeolocation({ latitude: 23.62, longitude: 90.4125 });
  const p = await context.newPage();
  p.setDefaultTimeout(20000);
  let errors = 0, submitted = false, rows = [];
  p.on("pageerror", () => errors++);
  await p.route("**/*", (route) =>
    [origin, host].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
  try {
    await p.goto(host + "/emergency-request", { waitUntil: "domcontentloaded" });
    const field = (name) => p.locator('main form [name="' + name + '"]');
    await button(p, "Use My Current Location").waitFor();
    await p.locator("main form button[type=submit]").click();
    await p.getByText("Please review the highlighted fields before broadcasting.").waitFor();
    check(true, requester.size + " request field validation");
    await field("patientName").fill(privateFields[0]);
    await field("contactNumber").fill(privateFields[1]);
    await field("bloodGroup").selectOption("B+");
    await field("hospitalPreset").selectOption("__custom__");
    await field("hospitalName").fill(label);
    await field("addressText").fill(long ? "A".repeat(92) : "Central test area");
    await field("deadlinePreset").selectOption("0.25");
    await field("notes").fill(privateFields[2]);
    await button(p, "Use My Current Location").click();
    await p.getByText(/Validated Coordinates:/).first().waitFor();
    submitted = true;
    await p.locator("main form button[type=submit]").click();
    await p.getByText("Emergency Request Broadcast Confirmed", { exact: true }).waitFor();
    check(await visible(p, "Stage 1 (3 km)"), requester.size + " confirmed stage");
    ensure(await visible(p, "1 Donor"), "isolated initial match");
    check(errors === 0, requester.size + " broadcast without browser errors");
    await button(p, "Go to Requester Dashboard").click();
    await p.waitForURL(host + "/dashboard/requester?created=*");
    await p.getByText(label, { exact: true }).first().waitFor();
  } finally {
    try {
      if (submitted) {
        // Discover only this run's own test rows even if a browser assertion failed after commit.
        rows = await read(admin.from("blood_requests").select("id").eq("is_test", true)
          .eq("requester_id", userIds[0]).eq("hospital_name", label), "request confirmation");
        for (const row of rows) if (!requestIds.includes(row.id)) requestIds.push(row.id);
      }
    } finally {
      await p.close();
    }
  }
  ensure(rows.length === 1, "exactly one request persisted");
  const id = rows[0].id;
  check(true, requester.size + " browser submission persisted and redirected");

  const row = await state(id);
  ensure(
    row.is_test &&
      row.current_stage === 1 &&
      row.status === "open" &&
      Date.parse(row.deadline) - Date.parse(row.created_at) === 900000,
    "first stage",
  );
  log("Request open", label, "deadline", row.deadline);
  return { id, ...row };
}
function state(id) {
  return read(
    admin
      .from("blood_requests")
      .select("is_test,status,created_at,current_stage,deadline,next_escalation_at,last_expanded_at")
      .eq("id", id)
      .single(),
    "test status",
  );
}
// The Next middleware redirects anonymous dashboard requests to localhost.
// Bind only to loopback and use that canonical origin throughout the browser run.
async function startSite() {
  ensure(
    !(await fetch(host, { signal: AbortSignal.timeout(1500) })
      .then(() => true)
      .catch(() => false)),
    "test port occupied",
  );
  const serverEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" };
  delete serverEnv.SUPABASE_SECRET_KEY;
  delete serverEnv.BLOODRADAR_TEST_ENV_FILE;
  serverEnv.NEXT_PUBLIC_SUPABASE_URL = origin;
  serverEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  server = require("node:child_process").spawn(
    process.execPath,
    [local.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", "3417"],
    { cwd: root, env: serverEnv, windowsHide: true, stdio: "ignore" },
  );
  ensure(
    await until(async () => {
      ensure(server.exitCode == null, "test server exited");
      return fetch(host + "/login")
        .then((r) => r.ok)
        .catch(() => false);
    }, 20000),
    "test server unavailable",
  );
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const role of ["admin", "requester", "donor"]) {
    const r = await fetch(host + "/dashboard/" + role, { redirect: "manual" });
    check([307, 308].includes(r.status) && new URL(r.headers.get("location"), host).pathname === "/login",
      "anonymous " + role + " redirect");
    await r.body?.cancel();
  }
  const login = await fetch(host + "/login");
  check(login.ok && !login.headers.has("x-powered-by") && login.headers.get("x-frame-options") === "DENY" &&
    login.headers.get("x-content-type-options") === "nosniff" && login.headers.get("permissions-policy")?.includes("geolocation=(self)"),
    "browser security headers");
  await login.body?.cancel();
  log("Local production build, Chrome", browser.version());
}
const designs = [
  ["desktop", 1440, 900],
  ["tablet", 768, 1024],
  ["mobile", 390, 844],
];
const button = (p, text) => p.getByRole("button", { name: text, exact: true });
const visible = async (p, text) => p.getByText(text, { exact: true }).first().isVisible();
const body = (p) => p.locator("main").innerText({ timeout: 5000 });
async function openPage(actor, design, session) {
  const [size, width, height] = design;
  const name = actor.role + actor.index + "-" + size;
  where = name + " login";
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: size !== "desktop",
    hasTouch: size !== "desktop",
    timezoneId: "Asia/Dhaka",
    locale: "en-US",
    storageState: session,
    serviceWorkers: "block",
  });
  const p = await context.newPage();
  const d = {
    p,
    context,
    name,
    size,
    actor,
    posts: 0,
    errors: 0,
    leaks: 0,
    blocked: 0,
    inspect: [],
    requests: 0,
  };
  pages.push(d);
  p.setDefaultTimeout(10000);
  p.on("requestfailed", (r) => {
    const url = new URL(r.url());
    if (
      !d.offlineTest &&
      (url.origin === origin || url.origin === host) &&
      r.failure()?.errorText !== "net::ERR_ABORTED"
    )
      log(name, "request failed", url.origin === origin ? "auth" : "local");
  });
  p.on("response", (r) => {
    const u = new URL(r.url());
    if ((u.origin === origin || u.pathname.startsWith("/dashboard/")) && r.status() >= 400)
      log(name, u.origin === origin ? "api" : "app", r.request().method(), r.status());
  });
  function runtimeError(message) {
    d.errors++;
    // Never log raw errors, URLs, request bodies or login fields.
    const category =
      /Minified React error #\d+|Hydration|TypeError|AbortError|NotFoundError|ResizeObserver|ReferenceError|Failed to fetch|Loading chunk|NetworkError|removeChild|insertBefore|Failed to execute|timeout/i.exec(
        message,
      );
    log("Browser exception", name, where, category?.[0] || "other");
  }
  p.on("pageerror", (e) => runtimeError(e.message + " " + e.name));
  p.on("console", (m) => {
    if (m.type() === "error" && /hydration|react error|did not match/i.test(m.text())) runtimeError(m.text());
  });
  await p.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      d.delayScripts &&
      url.origin === host &&
      url.pathname.startsWith("/_next/static/") &&
      url.pathname.endsWith(".js")
    ) {
      // Cross a second boundary during hydration to catch server/client clock drift.
      d.delayedChunks++;
      await sleep(1400);
    }
    if (
      d.failOnce &&
      url.origin === host &&
      url.pathname.startsWith("/dashboard/") &&
      route.request().method() === "POST"
    ) {
      d.failOnce = false;
      await sleep(1600);
      return route.abort("internetdisconnected");
    }
    if ([origin, host].includes(url.origin)) return route.continue();
    return route.abort();
  });
  p.on("request", (r) => {
    if (r.url().startsWith(host + "/dashboard/") && r.method() === "POST") d.posts++;
  });
  p.on("response", (r) => {
    if (actor.role !== "donor" || !r.url().startsWith(host + "/dashboard/") || r.status() !== 200) return;
    d.inspect.push(
      r
        .text()
        .then((text) => {
          d.requests++;
          if (
            privateFields.some((v) => text.includes(v)) ||
            /patient_name|contact_number|p_latitude|p_longitude|23\.62[,"]|90\.4125/.test(text)
          )
            d.leaks++;
        })
        .catch(() => {
          d.blocked++;
        }),
    );
  });
  const path = "/dashboard/" + actor.role;
  if (!session) {
    await p.goto(host + path, { waitUntil: "domcontentloaded" });
    ensure(await until(() => p.url().includes("/login"), 9000), "anonymous protected route");
    await p.waitForLoadState("networkidle", { timeout: 7000 }).catch(() => {});
    await sleep(500);
    await p.locator("input[type=email]").fill(actor.email);
    await p.locator("input[type=password]").fill(actor.password);
    await p.locator("button[type=submit]").click();
    const signed = await until(() => p.url().startsWith(host + path), 18000);
    if (!signed) {
      const content = await body(p).catch(() => "");
      log(
        name,
        "login screen",
        d.errors,
        [
          "Invalid email",
          "Connection Error",
          "Signing in",
          "Database is not connected",
          "confirmed",
          "Failed to fetch",
          "rate limit",
          "provide both",
          "incorrect",
          "Sign in failed",
        ].filter((v) => content.includes(v)),
      );
    }
    ensure(signed, "interactive login redirect " + name);
  } else await p.goto(host + path, { waitUntil: "domcontentloaded" });
  await p.getByText("Welcome, " + actor.fullName, { exact: true }).waitFor({ timeout: 17000 });
  if (!session) {
    await p.goto(host + "/dashboard/" + (actor.role === "requester" ? "donor" : "requester"), {
      waitUntil: "domcontentloaded",
    });
    await p.getByText("Welcome, " + actor.fullName, { exact: true }).waitFor();
    check(p.url().startsWith(host + path), name + " cross-role redirect");
    await p.goto(host + "/dashboard/admin", { waitUntil: "domcontentloaded" });
    check(p.url().startsWith(host + path), name + " admin redirect");
  }
  await button(p, actor.role === "requester" ? "Refresh" : "Refresh Alerts").waitFor();
  await p.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  if (size !== "desktop") {
    const toggle = button(p, "Toggle navigation menu");
    await toggle.click();
    check(
      await until(async () => (await p.locator('a[href="' + path + '"]:visible').count()) > 0, 3000),
      name + " navigation",
    );
    await toggle.click();
  }
  return d;
}
async function group(actor, all = true) {
  const primary = await openPage(actor, designs[0]);
  const state = full ? undefined : await primary.context.storageState();
  return all
    ? [primary, ...(await Promise.all(designs.slice(1).map((design) => openPage(actor, design, state))))]
    : [primary];
}
async function layout(d, step, shot = false) {
  const { p, name } = d;
  const info = await p.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const offenders = [...document.querySelectorAll("main *")].filter((e) => {
      const b = e.getBoundingClientRect();
      if (b.width <= 0) return false;
      if (b.right > width + 1 || b.left < -1) return true;
      // The animation extends beyond its own 8 px origin. Check the visible
      // pulse against the enclosing badge, and all other content as usual.
      const pulse = e.querySelector(":scope > .animate-ping.absolute");
      if (pulse && e.matches("span.relative.h-2.w-2") && !e.textContent.trim()) {
        const a = pulse.getBoundingClientRect(),
          badge = e.parentElement.getBoundingClientRect();
        return (
          a.left < badge.left - 1 ||
          a.right > badge.right + 1 ||
          a.top < badge.top - 1 ||
          a.bottom > badge.bottom + 1
        );
      }
      return (
        e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === "visible"
      );
    });
    return {
      width,
      scroll: document.documentElement.scrollWidth,
      offenders: offenders.slice(0, 5).map((e) => e.tagName + "." + String(e.className).slice(0, 40)),
    };
  });
  if (info.scroll > info.width + 1 || info.offenders.length)
    log("Layout detail", step, name, JSON.stringify(info));
  check(info.scroll <= info.width + 1 && !info.offenders.length, name + " " + step + " fit");
  if (shot) {
    await p.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await sleep(160);
    await p.screenshot({
      path: path.join(report, name + "-" + step + ".png"),
      fullPage: true,
      animations: "disabled",
      mask: [
        p.getByText(/^(ID: |Alert: )/),
        ...privateFields.map((v) => p.getByText(v, { exact: false })),
        p.getByText(d.actor.email, { exact: false }),
      ],
      maskColor: "#33333b",
    });
  }
}
async function refresh(d, manual = true) {
  const { p, actor } = d;
  const b = button(p, actor.role === "requester" ? "Refresh" : "Refresh Alerts");
  const before = d.posts;
  if (manual) await b.click();
  const sent = await until(() => d.posts > before, 2500, 80);
  if (sent) await b.waitFor();
  return sent;
}

// Fail one read on this page only. Authentication and all mutations remain real.
async function networkCheck(d) {
  const { p, name } = d,
    req = d.actor.role === "requester";
  const refreshName = req ? "Refresh" : "Refresh Alerts",
    loading = req ? "Refreshing..." : "Checking...",
    retry = req ? "Retry Loading" : "Retry Check";
  d.failOnce = true;
  d.offlineTest = true;
  await button(p, refreshName).click();
  check(
    await until(
      async () => (await button(p, loading).isVisible()) && (await button(p, loading).isDisabled()),
      3300,
      100,
    ),
    name + " busy disabled",
  );
  const failed = await until(() => button(p, retry).isVisible(), 6000, 200);
  check(failed, name + " failed request feedback");
  d.failOnce = false;
  d.offlineTest = false;
  if (failed) {
    await button(p, retry).click();
    check(
      await until(
        async () => !(await button(p, retry).isVisible()) && (await button(p, refreshName).isVisible()),
        10000,
        200,
      ),
      name + " recovery",
    );
  } else await p.reload({ waitUntil: "domcontentloaded" });
}
async function probeBrowser(requesters, donors) {
  const all = [...requesters, ...donors];
  where = "empty state";
  await Promise.all(
    all.map(async (d) => {
      check(
        await visible(
          d.p,
          d.actor.role === "requester"
            ? "No emergency requests yet"
            : "No active emergency alerts near you right now",
        ),
        d.name + " empty",
      );
      await layout(d, "empty");
      check(await refresh(d), d.name + " empty refresh sent");
    }),
  );
  log("Checked empty screens and manual refresh");
  where = "simulated network interruption";
  await Promise.all(all.map(networkCheck));
  log("Checked loading, network errors and retry");
  const a = await createRequest(requesters[2], "Cancellation Trial", true);
  where = "active views";
  await Promise.all(
    all.map(async (d) => {
      d.delayedChunks = 0;
      d.delayScripts = true;
      await d.p.reload({ waitUntil: "domcontentloaded" });
      await d.p.getByText("Cancellation Trial", { exact: true }).first().waitFor({ timeout: 15000 });
      await d.p.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
      d.delayScripts = false;
      check(d.delayedChunks > 0 && d.errors === 0, d.name + " delayed hydration");
      await layout(d, "active", true);
      if (d.size === "mobile") {
        await d.p.setViewportSize({ width: 320, height: 720 });
        await layout(d, "narrow");
        await d.p.setViewportSize({ width: 390, height: 844 });
      }
    }),
  );
  log("Checked populated views");
  const mobile = requesters[2].p;
  where = "cancellation";
  await button(mobile, "Cancel Request").click();
  check(
    await mobile.evaluate(() =>
      [...document.querySelectorAll("button")]
        .filter((b) => b.textContent.includes("Confirm Cancellation"))
        .every((b) => b.getBoundingClientRect().right <= innerWidth && b.getBoundingClientRect().left >= 0),
    ),
    "mobile modal fits",
  );
  await button(mobile, "Keep Request Open").click();
  check((await state(a.id)).status === "open", "dismiss cancellation");
  await button(mobile, "Cancel Request").click();
  await button(mobile, "Confirm Cancellation").click();
  ensure(await until(() => visible(mobile, "Cancelled (1)")), "cancel action response");
  check((await state(a.id)).status === "cancelled", "mobile cancel persisted");
  await Promise.all(
    donors.map(async (d) => {
      await refresh(d);
      check(
        await until(() => visible(d.p, "No active emergency alerts near you right now")),
        d.name + " cancellation",
      );
    }),
  );
  log("Cancellation checked");
}
// Only pg_cron changes stages. No manual worker invocation or clock overrides.
async function live(requesters, donors) {
  where = "second and third donor sign-in";
  const far = await Promise.all([openPage(users[2], designs[1]), openPage(users[3], designs[2])]);
  const allD = [...donors, ...far],
    six = [...requesters, ...donors];
  // Leave time to observe a pending expiry between the deadline and the following tick.
  if (new Date().getSeconds() > 32) await sleep((65 - new Date().getSeconds()) * 1000);
  const fixture = await createRequest(requesters[0], "Stage H Test Hospital");
  const deadline = Date.parse(fixture.deadline);
  const waitUntil = async (at) => {
    if (at > Date.now()) await sleep(at - Date.now());
  };
  const timer = '[title="Remaining time before emergency deadline"]';
  const empty = "No active emergency alerts near you right now";
  const firstName = "Stage H Test Hospital";
  await Promise.all(
    requesters.map(async (d) => {
      const sent = await refresh(d);
      check(
        sent && (await until(() => visible(d.p, firstName), 9000)),
        d.name + " terminal refresh discovers new request",
      );
      if (!(await visible(d.p, firstName))) await d.p.reload({ waitUntil: "domcontentloaded" });
      await button(d.p, "Active (1)").click();
      check(!(await visible(d.p, "Cancellation Trial")), d.name + " active filter");
    }),
  );
  async function checkStage(stage) {
    where = "automatic stage " + stage;
    const km = [0, 3, 5, 10][stage];
    const row = await state(fixture.id);
    check(
      row.status === "open" && row.current_stage === stage && row.deadline === fixture.deadline,
      "database stage " + stage,
    );
    const before = failures.length;
    await Promise.all(
      [...requesters, ...allD].map(async (d) => {
        const { p, name, actor } = d;
        const requester = actor.role === "requester",
          within = requester || actor.index <= stage;
        const expected = requester
          ? "Open · Stage " + stage + " (" + km + " km)"
          : within
            ? "Stage " + stage + " (" + km + " km radius)"
            : empty;
        const ok = await until(() => visible(p, expected), 42000, 800);
        check(ok, name + " automatic stage " + stage);
        const text = await body(p);
        if (requester) {
          check(
            text.includes("Matched Donors Notified:") &&
              new RegExp("Matched Donors Notified:\\s*" + stage + "\\b").test(text),
            name + " matched total " + stage,
          );
          check(
            (await p.locator('[aria-current="step"]').count()) === 1 &&
              text.includes(
                stage === 3
                  ? "Maximum 10 km radius active"
                  : "Next expansion (" + (stage === 1 ? 5 : 10) + " km) in",
              ),
            name + " progress " + stage,
          );
          check(
            privateFields.every((f) => text.includes(f)),
            name + " requester owns details " + stage,
          );
        } else {
          check(
            !privateFields.some((v) => text.includes(v)) && !/23\.62|90\.4125/.test(text),
            name + " privacy " + stage,
          );
          check(
            (await p.getByText(firstName, { exact: true }).count()) === (within ? 1 : 0),
            name + " alert eligibility " + stage,
          );
          if (within)
            check(
              /~\d+\.\d km away/.test(text) && text.includes("Available in Phase 08"),
              name + " approximate distance " + stage,
            );
        }
        await layout(d, "stage" + stage, true);
      }),
    );
    const n = await read(
      admin
        .from("notifications")
        .select("user_id,stage")
        .eq("request_id", fixture.id)
        .eq("type", "emergency_alert"),
      "recipient totals",
    );
    check(
      n.length === stage &&
        new Set(n.map((a) => a.user_id)).size === stage &&
        n
          .map((a) => a.stage)
          .sort()
          .join(",") === [1, 2, 3].slice(0, stage).join(","),
      "unique recipients " + stage,
    );
    log("Stage", stage, "radius", km, "recipients", n.length, "new issues", failures.length - before);
    if (stage === 1) {
      await Promise.all(
        six.map(async (d) => {
          const t = d.p.locator(timer).first();
          if (!(await t.isVisible())) {
            check(false, d.name + " timer visible");
            return;
          }
          const start = await t.innerText();
          await sleep(2450);
          const finish = await t.innerText();
          const seconds = (v) => v.split(":").reduce((sum, c) => sum * 60 + Number(c), 0);
          check(
            seconds(start) > seconds(finish) &&
              Math.abs(seconds(finish) - (deadline - Date.now()) / 1000) < 5,
            d.name + " working countdown",
          );
        }),
      );
      const m = requesters[2];
      const previous = m.posts;
      await m.p.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await sleep(19000);
      check(m.posts === previous, m.name + " hidden pause");
      await m.p.evaluate(() => {
        delete document.visibilityState;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      check(await until(() => m.posts > previous, 4500), m.name + " visible catch up");
      log("Countdown and visibility checks finished");
    }
  }
  await checkStage(1);
  for (const next of [2, 3]) {
    const due = Date.parse((await state(fixture.id)).next_escalation_at);
    ensure(Number.isFinite(due), "missing next expansion");
    log("Waiting for expansion", next, new Date(due).toISOString());
    await waitUntil(due + 2400);
    if (Date.now() + 3000 < Math.ceil(due / 60000) * 60000) {
      await Promise.all(
        requesters.map(async (d) =>
          check((await body(d.p)).includes("Pending expansion"), d.name + " pending stage " + next),
        ),
      );
    }
    await waitUntil(Math.ceil(due / 60000) * 60000 + 2000);
    ensure(
      await until(async () => (await state(fixture.id)).current_stage === next, 78000, 3500),
      "scheduled expansion " + next,
    );
    await checkStage(next);
  }
  where = "deadline observation";
  await waitUntil(deadline - 17500);
  const mobile = requesters[2].p;
  if (await button(mobile, "Cancel Request").isVisible()) await button(mobile, "Cancel Request").click();
  check(await button(mobile, "Confirm Cancellation").isVisible(), "confirmation open before deadline");
  check((await state(fixture.id)).status === "open", "database open before deadline");
  await waitUntil(deadline + 3600);
  const pending = await state(fixture.id);
  await Promise.all(
    [...requesters, ...allD].map(async (d) => {
      const { p, name, actor } = d;
      if (actor.role === "requester") {
        check(
          !(await button(p, "Cancel Request").isVisible()) &&
            !(await button(p, "Confirm Cancellation").isVisible()) &&
            (await button(p, "Active (0)").isVisible()),
          name + " no expired action",
        );
        if (await button(p, "Expired (1)").isVisible()) await button(p, "Expired (1)").click();
        const text = await body(p);
        check(
          text.includes(firstName) && text.includes("Search stopped at Stage 3 (deadline reached)"),
          name + " deadline filter",
        );
        if (pending.status === "open")
          check(text.includes("Deadline Reached (Expired State)"), name + " awaiting sweep");
      } else
        check((await visible(p, empty)) && !(await visible(p, firstName)), name + " no overdue donor alert");
      await layout(d, "pending", d.size === "mobile");
    }),
  );
  log("Deadline observed, stored status", pending.status, "issues", failures.length);
  await waitUntil(Math.ceil(deadline / 60000) * 60000 + 2000);
  ensure(
    await until(async () => (await state(fixture.id)).status === "expired", 78000, 4000),
    "scheduled expiry",
  );
  await Promise.all(
    requesters.map(async (d) => {
      const { p, name } = d;
      check(await until(() => visible(p, "Expired"), 40000, 800), name + " auto expiry");
      check(await refresh(d), name + " refresh after expiry");
      await layout(d, "expired", true);
      await button(p, "Cancelled (1)").click();
      check(
        (await visible(p, "Cancellation Trial")) && !(await visible(p, firstName)),
        name + " cancelled filter",
      );
      await button(p, "All (2)").click();
      check((await visible(p, firstName)) && (await visible(p, "Cancellation Trial")), name + " all filter");
    }),
  );
  await Promise.all(
    allD.map(async (d) => {
      check(
        (await visible(d.p, empty)) && !(await visible(d.p, firstName)),
        d.name + " inactive after expiry",
      );
      const active = await read(d.actor.db.rpc("get_donor_emergency_alerts"), "terminal donor RPC");
      check(active.length === 0, d.name + " no active RPC alerts");
    }),
  );
  const logs = await read(
    admin
      .from("scheduler_logs")
      .select("outcome,failed_count,expired_count,escalated_count,started_at")
      .eq("job_name", "process_emergency_cascades")
      .eq("batch_limit", 50)
      .gte("started_at", fixture.created_at)
      .order("started_at"),
    "scheduler history",
  );
  check(
    logs.length >= 15 &&
      logs.every((r) => r.outcome === "completed" && r.failed_count === 0) &&
      logs.filter((r) => r.escalated_count === 1).length === 2 &&
      logs.filter((r) => r.expired_count === 1).length === 1,
    "scheduled logs during browser verification",
  );
  fs.writeFileSync(
    path.join(report, "cycle.json"),
    JSON.stringify(
      {
        created_at: fixture.created_at,
        deadline: fixture.deadline,
        storedAfterDeadline: pending.status,
        logs,
        counts: pages.map((d) => ({
          name: d.name,
          pollsAndActions: d.posts,
          privateFieldsFound: d.leaks,
          readResponses: d.requests,
          unreadableResponses: d.blocked,
        })),
      },
      null,
      2,
    ),
  );
  log("Cycle done", logs.length, "runs", "failures", failures.length);
}
async function main() {
  ensure(
    config.NEXT_PUBLIC_SUPABASE_URL === origin &&
      config.SUPABASE_SECRET_KEY &&
      config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    "development target",
  );
  fs.mkdirSync(report, { recursive: true });
  await startSite();
  admin = client(config.SUPABASE_SECRET_KEY);
  baseline = await baselineState();
  ensure(
    baseline.profiles.length === 2 &&
      baseline.profiles.every((p) => p.is_test && p.is_active) &&
      baseline.donors.length === 1 &&
      !baseline.requests.length &&
      !baseline.alerts.length &&
      !baseline.responses.length &&
      baseline.demo === false,
    "baseline changed",
  );
  startedAt = new Date().toISOString();
  const req = await createActor("requester", 0),
    donor = await createActor("donor", 1);
  if (full) {
    await createActor("donor", 2);
    await createActor("donor", 3);
  }
  const [requesters, donors] = await Promise.all([group(req), group(donor)]);
  log("Authenticated six role and viewport combinations");
  for (const d of requesters) {
    const page = await d.context.newPage();
    try {
      await page.route("**/*", (route) =>
        [origin, host].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
      );
      await page.goto(host + "/emergency-request", { waitUntil: "domcontentloaded" });
      await page.locator("main form").waitFor({ timeout: 15000 });
      const text = await body(page);
      check(
        /3 km[\s\S]*5 km[\s\S]*10 km[\s\S]*deadline/.test(text) &&
          !/PostGIS|PostgreSQL|scheduled sweeps|Anon Key|\.env\.local/.test(text),
        d.name + " matching explanation",
      );
    } finally {
      await page.close();
    }
  }
  await probeBrowser(requesters, donors);
  if (full) await live(requesters, donors);
}
(async () => {
  try {
    await main();
  } catch (e) {
    const fault = e.safe || e.name;
    log(
      "STOP",
      where,
      fault,
      String(e.stack || "")
        .split("\n")
        .filter((v) => v.includes(__filename))
        .slice(0, 3)
        .map((v) => v.match(/:\d+:\d+/)?.[0])
        .join(" "),
    );
    failures.push(where + " " + fault);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server && server.exitCode === null) server.kill();
    for (const d of pages) {
      await Promise.allSettled(d.inspect);
      check(d.errors === 0, d.name + " no runtime errors");
      if (d.actor.role === "donor") {
        check(d.requests > 0, d.name + " received dashboard payloads");
        check(d.leaks === 0, d.name + " no private fields in inspected dashboard responses");
      }
    }
    if (admin && baseline && userIds.length) {
      try {
        // The development key may have rotated during a long cycle. Re-read it before teardown.
        const latest = readConfig();
        if (latest.NEXT_PUBLIC_SUPABASE_URL === origin && latest.SUPABASE_SECRET_KEY) {
          admin = client(latest.SUPABASE_SECRET_KEY);
        }
        await cleanupPhase7Fixtures(admin, requestIds, userIds);
        const after = await baselineState();
        check(JSON.stringify(after) === JSON.stringify(baseline), "original database state");
        for (const id of userIds) {
          const r = await admin.auth.admin.getUserById(id);
          check(r.error?.status === 404 && !r.data?.user, "temporary Auth account removed");
        }
        if (!process.exitCode && JSON.stringify(after) === JSON.stringify(baseline)) log("Baseline restored");
      } catch {
        failures.push("cleanup verification");
      }
    }
    if (fs.existsSync(report))
      fs.writeFileSync(
        path.join(report, "checks.json"),
        JSON.stringify({ startedAt, finished: new Date().toISOString(), results, failures }, null, 2),
      );
    log("Tests", results.length, "failures", failures.length, "run", stamp);
    if (failures.length) process.exitCode = 1;
  }
})().catch(() => {
  log("Harness failed");
  process.exitCode = 1;
});

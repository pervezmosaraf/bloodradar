"use client";
import { useEffect, useState, useRef } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { MailReport } from "./MailReport";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { createClient as mailClient } from "@supabase/supabase-js";
import { BLOOD_GROUPS } from "@/lib/constants/bloodGroups";
import { Navbar } from "@/components/navigation/Navbar";
import { AdminDashboardClient } from "./AdminDashboardClient";
import { moderate } from "./actions";
import {
  Activity,
  Users,
  Heart,
  Hospital,
  Bell,
  Map,
  ShieldCheck,
  Settings,
  Files,
  Headphones,
  History,
  Lock,
  LayoutDashboard,
  UserCog,
  Search,
  RefreshCw,
} from "lucide-react";
import type { UserRole } from "@/types/database.types";

const Coverage = dynamic(() => import("./Coverage"), { ssr: false });
const menus = [
  ["analytics", "Overview & reports", LayoutDashboard, "analyst"],
  ["users", "User Management", Users, ""],
  ["donors", "Donor search", Heart, ""],
  ["requests", "Emergency requests", Hospital, "moderator"],
  ["donations", "Donation history", Activity, ""],
  ["coverage", "Coverage map", Map, "analyst"],
  ["notifications", "Notifications", Bell, ""],
  ["tickets", "Support tickets", Headphones, "moderator support"],
  ["security", "Security", ShieldCheck, ""],
  ["audit", "Data access log", History, ""],
  ["roles", "Admin roles", UserCog, "super"],
  ["settings", "Website settings", Settings, "super"],
  ["legacy", "Operations", Files, ""],
  ["mfa", "Two-factor login", Lock, "all"],
] as const;
type Row = Record<string, string | number | boolean | null>;
type Report = {
  metrics: Row;
  growth: Row[];
  groups: Row[];
  leaders: Row[];
  areas: Row[];
  cells: Row[];
};
type Result = Row | Row[] | Report;
type Session = { role: string; strong: boolean; test: boolean };
const input =
  "min-w-0 max-w-full rounded-lg bg-neutral-950 border border-neutral-700 px-3 py-2 text-sm";
const btn = input + " hover:border-rose-400 disabled:opacity-40";
const primary =
  "rounded-lg bg-rose-700 hover:bg-rose-600 text-white px-4 py-2 font-semibold disabled:opacity-50";
const panel =
  "rounded-2xl border border-neutral-800 bg-neutral-950 p-4 space-y-4 min-w-0";
const labels: Record<string, string> = {
  id: "Reference",
  day: "Day",
  next_eligible: "Cooldown ends",
  duplicate_phone: "Possible duplicate",
  last_login: "Last sign-in",
  verified: "Email verified",
};
const label = (key: string) =>
  labels[key] ?? key.replaceAll("_", " ").replace(/^./, (x) => x.toUpperCase());
function show(v: Row[string]) {
  if (v == null) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (
    typeof v === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:/.test(v) &&
    !Number.isNaN(Date.parse(v))
  )
    return new Date(v).toLocaleString("en-GB", {
      timeZone: "Asia/Dhaka",
      dateStyle: "medium",
      timeStyle: "short",
    });
  return String(v);
}
function Metrics({ data }: { data: Row }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
      {Object.entries(data).map(([k, v]) => (
        <div
          key={k}
          className="rounded-xl bg-neutral-900 p-3 border border-neutral-800"
        >
          <p className="text-xs text-neutral-400">{k}</p>
          <p className="text-xl font-semibold mt-2 tabular-nums break-words">
            {show(v)}
          </p>
        </div>
      ))}
    </div>
  );
}
function exportReport(report: Report, excel: boolean) {
  const parts = [
    Object.entries(report.metrics).map(([metric, value]) => ({
      metric,
      value,
    })),
    report.growth,
    report.groups,
    report.leaders ?? [],
  ];
  const rows = parts.flatMap((a) =>
    a.length
      ? [Object.keys(a[0]), ...a.map((x) => Object.values(x).map(show)), []]
      : [],
  );
  const xml = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const body = excel
    ? '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Report"><Table>' +
      rows
        .map(
          (a) =>
            "<Row>" +
            a
              .map(
                (v) =>
                  '<Cell><Data ss:Type="String">' + xml(v) + "</Data></Cell>",
              )
              .join("") +
            "</Row>",
        )
        .join("") +
      "</Table></Worksheet></Workbook>"
    : rows
        .map((a) =>
          a
            .map(
              (v) =>
                '"' + v.replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"',
            )
            .join(","),
        )
        .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([body], { type: excel ? "application/xml" : "text/csv" }),
  );
  link.download = "BloodRadar-report." + (excel ? "xml" : "csv");
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
function Chart({
  rows,
  keys,
  title,
}: {
  rows: Row[];
  keys: string[];
  title: string;
}) {
  const max = Math.max(
    1,
    ...rows.flatMap((r) => keys.slice(1).map((k) => Number(r[k]))),
  );
  return (
    <section className={panel}>
      <h3 className="font-semibold">{title}</h3>
      <div className="flex flex-wrap gap-3 text-xs">
        {keys.slice(1).map((k, i) => (
          <span
            key={k}
            className={["text-rose-300", "text-teal-300", "text-sky-300"][i]}
          >
            {label(k)}
          </span>
        ))}
      </div>
      {rows.map((r, j) => (
        <div
          key={j}
          className="grid grid-cols-[5rem_1fr] gap-2 text-xs tabular-nums items-center"
        >
          <span>{show(r[keys[0]])}</span>
          <div>
            {keys.slice(1).map((k, i) => (
              <div className="flex gap-2 items-center" key={k}>
                <div className="flex-1 bg-neutral-800 rounded">
                  <div
                    className={
                      "h-1.5 rounded " +
                      ["bg-rose-400", "bg-teal-400", "bg-sky-400"][i]
                    }
                    style={{ width: (100 * Number(r[k])) / max + "%" }}
                  />
                </div>
                <span className="min-w-6 text-right">{show(r[k])}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function TwoFactor({ challenge }: { challenge: boolean }) {
  const [factor, setFactor] = useState(""),
    [qr, setQr] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function start(code?: string) {
    setBusy(true);
    setMessage("");
    try {
      const mfa = createClient().auth.mfa;
      if (code) {
        const { error } = await mfa.challengeAndVerify({
          factorId: factor,
          code,
        });
        if (error) throw error;
        location.reload();
        return;
      }
      if (challenge) {
        const { data, error } = await mfa.listFactors();
        if (error || !data.totp[0]) throw Error();
        setFactor(data.totp[0].id);
      } else {
        const { data, error } = await mfa.enroll({
          factorType: "totp",
          friendlyName: "BloodRadar " + Date.now(),
        });
        if (error) throw error;
        setFactor(data.id);
        setQr(data.totp.qr_code);
      }
    } catch {
      setMessage("Unable to verify. Check the authenticator time and retry.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={panel}>
      <h2 className="text-lg font-bold">Authenticator verification</h2>
      <p>
        {challenge
          ? "Verify with your authenticator to unlock administration."
          : "Use a private device. Scan the QR code and verify a six-digit code. Future admin sessions require your authenticator. Keep a secure recovery copy in your authenticator."}
      </p>
      {!factor ? (
        <button disabled={busy} className={primary} onClick={() => start()}>
          {challenge ? "Enter verification code" : "Set up authenticator"}
        </button>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void start(String(new FormData(e.currentTarget).get("code")));
          }}
        >
          {qr && (
            <div className="bg-white p-3 max-w-64">
              <Image
                unoptimized
                width={224}
                height={224}
                alt="Private authenticator QR code"
                src={qr}
              />
            </div>
          )}
          <input
            className={input}
            aria-label="Verification code"
            placeholder="6 digits"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            required
          />
          <button disabled={busy} className={primary}>
            Verify
          </button>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
function Options({
  name,
  values,
  initial,
}: {
  name: string;
  values: readonly string[];
  initial?: string;
}) {
  return (
    <select
      aria-label={label(name)}
      name={name}
      defaultValue={initial}
      className={input}
    >
      {values.map((x) => (
        <option key={x} value={x}>
          {x || "All " + label(name)}
        </option>
      ))}
    </select>
  );
}
const defaults = { query_text: "", area: "", mode: "", bg: "", period: "day" };
const modes: Record<string, string[]> = {
  requests: ["open", "locked", "completed", "expired", "cancelled"],
  donors: ["available", "unavailable", "cooldown"],
  tickets: ["Open", "In review", "Resolved", "Declined"],
  donations: ["pending", "confirmed"],
};
const settings: Record<string, string> = {
  brand: "Website name",
  contact: "Contact details",
  helpline: "Emergency helpline",
  reply: "Support email",
  privacy: "Privacy policy",
  terms: "Terms and conditions",
  backup: "Last verified backup (manual)",
  restore: "Last verified restore (manual)",
};
type User = { email: string; role: UserRole; fullName: string };
export function Console({ user, session }: { user: User; session: Session }) {
  const router = useRouter();
  const full = ["super", "admin"].includes(session.role);
  const [tab, setTab] = useState(
    session.role === "support"
      ? "tickets"
      : session.role === "moderator"
        ? "requests"
        : "analytics",
  );
  const [result, setResult] = useState<Result | null>(null);
  const [filters, setFilters] = useState(defaults),
    [page, setPage] = useState(0),
    [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false),
    [note, setNote] = useState("");
  const [legacy, setLegacy] = useState(0);
  const guard = useRef(false);
  const challenge = session.role === "challenge";
  useEffect(() => {
    if (challenge || tab === "legacy" || tab === "mfa") return;
    let active = true;
    async function load() {
      const db = createClient();
      const { data, error } = await db.rpc("ops_report", {
        section: tab,
        pg: page,
        ...filters,
      });
      if (!active) return;
      if (error || !data) {
        setResult(null);
        setNote("Report unavailable. Refresh or sign in again.");
        router.refresh();
        return;
      }
      setResult(data);
    }
    void load().catch(() => {
      if (active) setNote("Could not load the report.");
    });
    return () => {
      active = false;
    };
  }, [tab, page, revision, filters, challenge, router]);
  function choose(next: string, index = 0) {
    setLegacy(index);
    setTab(next);
    setPage(0);
    setFilters(defaults);
    setResult(null);
    setNote("");
    refresh((x) => x + 1);
  }
  function reload() {
    setResult(null);
    refresh((x) => x + 1);
  }
  async function act(
    task: string,
    id: string | null,
    values: Record<string, string>,
  ) {
    if (guard.current) return;
    const db = createClient();
    if (
      !["suspend", "reactivate", "flag", "review"].includes(task) &&
      !session.strong
    ) {
      setNote("Verify two-factor login first.");
      return;
    }
    if (
      !window.confirm(
        task === "announce"
          ? "Send this in-app message to the selected audience?"
          : "Confirm " + task + " for this record?",
      )
    )
      return;
    guard.current = true;
    setBusy(true);
    try {
      let status: string;
      if (["suspend", "reactivate", "flag", "review"].includes(task)) {
        status = await moderate(id!, task, values.kind);
      } else if (task === "reset") {
        const { data, error } = await db.rpc("ops_report", {
          section: "users",
          query_text: id,
        });
        const email = data?.find((x: Row) => x.id === id)?.email;
        if (error || !email) throw Error();
        const logged = await db.rpc("ops_change", {
          task: "reset_requested",
          target_id: id,
        });
        if (logged.error || logged.data !== "saved") throw Error();
        const mail = mailClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
          {
            auth: {
              storageKey: "br-reset-request",
              persistSession: false,
              detectSessionInUrl: false,
              autoRefreshToken: false,
              flowType: "implicit",
            },
          },
        );
        const sent = await mail.auth.resetPasswordForEmail(email, {
          redirectTo: location.origin + "/reset-password",
        });
        status = sent.error ? "failed" : "Reset link requested";
      } else {
        const { data, error } = await db.rpc("ops_change", {
          task,
          target_id: id,
          values_in: values,
        });
        if (error) throw error;
        status = data;
      }
      setNote(
        status === "saved"
          ? "Saved and recorded."
          : status === "busy"
            ? "Active emergency or confirmation prevents suspension."
            : status,
      );
      reload();
    } catch {
      setNote("Could not confirm the action. Refresh before retrying.");
    } finally {
      setBusy(false);
      guard.current = false;
    }
  }
  function submit(task: string, id: string | null = null) {
    return (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      void act(
        task,
        id,
        Object.fromEntries(new FormData(e.currentTarget)) as Record<
          string,
          string
        >,
      );
    };
  }
  if (challenge)
    return (
      <main className="min-h-screen p-6 max-w-lg mx-auto text-white">
        <TwoFactor challenge />
      </main>
    );
  const visible = menus.filter(
    ([, , , scope]) =>
      scope === "all" ||
      session.role === "super" ||
      (full && scope !== "super") ||
      scope.split(" ").includes(session.role),
  );
  const analytics = result as Report;
  const rows = Array.isArray(result) ? result : [];
  const options = result as Row;
  return (
    <div className="min-h-screen bg-black text-neutral-100 text-sm">
      {tab !== "legacy" && (
        <div className="print:hidden">
          <Navbar user={user} />
        </div>
      )}
      <div className="max-w-[1550px] mx-auto lg:grid lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-16 lg:max-h-[calc(100vh-4rem)] lg:overflow-y-auto lg:self-start bg-neutral-950 p-3 border-r border-neutral-900 print:hidden">
          <p className="px-3 py-3 text-xs font-bold tracking-widest uppercase text-rose-400">
            {session.role === "super" ? "Super Admin" : session.role}
            {session.test ? " · Test" : ""}
          </p>
          <nav
            aria-label="Administration"
            className="flex overflow-x-auto lg:flex-col gap-1"
          >
            {visible.map(([key, title, Icon]) => (
              <button
                key={key}
                aria-pressed={tab === key}
                className={
                  "flex items-center text-left gap-2.5 rounded-lg px-3 py-2.5 shrink-0 " +
                  (tab === key
                    ? "bg-rose-500/15 text-rose-300"
                    : "text-neutral-300 hover:bg-neutral-900")
                }
                onClick={() => choose(key)}
              >
                <Icon size={16} />
                {title}
              </button>
            ))}
            {full &&
              [
                "Donor Management",
                "Incomplete Donor Profiles",
                "Accounts",
                "Audit log",
                "Requests",
              ].map((name, i) => (
                <button
                  className="text-left text-xs text-neutral-400 hover:text-white shrink-0 px-3 py-2"
                  key={name}
                  onClick={() => choose("legacy", [3, 4, 1, 2, 0][i])}
                >
                  {name}
                </button>
              ))}
          </nav>
        </aside>
        {tab === "legacy" ? (
          <AdminDashboardClient
            key={revision}
            user={user}
            initial={null}
            startTab={legacy}
          />
        ) : (
          <main className="min-w-0 p-4 md:p-7 space-y-5">
            <header className="flex flex-wrap items-center gap-3 justify-between">
              <div>
                <p className="text-xs text-rose-400 font-semibold tracking-wider">
                  BLOODRADAR · DHAKA TIME
                </p>
                <h1 className="text-2xl font-bold mt-1">
                  {visible.find((x) => x[0] === tab)?.[1]}
                </h1>
              </div>
              <button
                className={btn + " print:hidden"}
                disabled={busy}
                onClick={() => {
                  setNote("");
                  reload();
                }}
              >
                <RefreshCw className="inline mr-2" size={14} />
                Refresh
              </button>
            </header>
            {!session.strong && tab !== "mfa" && (
              <button
                onClick={() => choose("mfa")}
                className="text-xs text-amber-200 print:hidden"
              >
                Set up two-factor login to unlock sensitive changes →
              </button>
            )}
            {note && (
              <p role="status" className="text-amber-200 break-words">
                {note}
              </p>
            )}
            {tab === "mfa" ? (
              session.strong ? (
                <p>Two-factor verification active.</p>
              ) : (
                <TwoFactor challenge={false} />
              )
            ) : (
              <>
                {[
                  "analytics",
                  "users",
                  "requests",
                  "donors",
                  "donations",
                  "tickets",
                  "audit",
                  "coverage",
                ].includes(tab) && (
                  <form
                    key={tab}
                    className="flex flex-wrap gap-2 print:hidden"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setFilters({
                        ...defaults,
                        ...Object.fromEntries(new FormData(e.currentTarget)),
                      });
                      setPage(0);
                      setNote("");
                      reload();
                    }}
                  >
                    {tab === "analytics" && (
                      <Options
                        name="period"
                        values={["day", "week", "month"]}
                      />
                    )}
                    {[
                      "users",
                      "requests",
                      "donors",
                      "donations",
                      "audit",
                    ].includes(tab) && (
                      <input
                        name="query_text"
                        className={input + " grow"}
                        maxLength={100}
                        aria-label="Search"
                        placeholder={
                          ["users", "donors"].includes(tab)
                            ? "Name, mobile, email or reference"
                            : "Search records"
                        }
                      />
                    )}
                    {["donors", "requests", "donations", "coverage"].includes(
                      tab,
                    ) && <Options name="bg" values={["", ...BLOOD_GROUPS]} />}
                    {tab === "donors" && (
                      <input
                        name="area"
                        placeholder="District, thana, area"
                        aria-label="Area"
                        maxLength={100}
                        className={input}
                      />
                    )}
                    {modes[tab] && (
                      <Options name="mode" values={["", ...modes[tab]]} />
                    )}
                    <button className={primary}>
                      <Search className="inline mr-2" size={14} />
                      Apply
                    </button>
                  </form>
                )}
                {!result && !note && <p role="status">Loading…</p>}

                {result && tab === "analytics" && (
                  <>
                    <Metrics data={analytics.metrics} />
                    <p className="text-xs text-neutral-400">
                      All-time totals unless stated. Finalized donation % uses
                      reported donations. Other percentages use all requests.
                      First acceptance averages requests with a recorded
                      acceptance.
                    </p>
                    <div className="flex gap-2 flex-wrap print:hidden">
                      <button
                        className={btn}
                        onClick={() => exportReport(analytics, false)}
                      >
                        CSV
                      </button>
                      <button
                        className={btn}
                        onClick={() => exportReport(analytics, true)}
                      >
                        Excel XML
                      </button>
                      <button className={btn} onClick={() => window.print()}>
                        Print / PDF
                      </button>
                    </div>
                    <div className="grid xl:grid-cols-2 gap-4">
                      <Chart
                        rows={analytics.growth}
                        keys={[
                          "period",
                          "registrations",
                          "donations",
                          "requests",
                        ]}
                        title={"Last 12 " + filters.period + "s"}
                      />
                      <div className="space-y-4">
                        <Chart
                          rows={analytics.groups}
                          keys={["group", "donors", "requests"]}
                          title="Blood group and demand"
                        />
                        <Chart
                          rows={analytics.leaders ?? []}
                          keys={["rank", "donations"]}
                          title="Top donors by count · anonymous rank"
                        />
                      </div>
                    </div>
                  </>
                )}
                {result && tab === "coverage" && (
                  <>
                    <p>
                      Approximate 0.1° cells. Each layer hides counts below
                      three. Districts and thanas are self-reported.
                    </p>
                    <Coverage cells={analytics.cells ?? []} />
                    <div className={panel}>
                      <h2>Donor coverage · lowest counts first</h2>
                      {(analytics.areas ?? []).map((a, i) => (
                        <div
                          key={i}
                          className="flex justify-between gap-3 break-all"
                        >
                          <span>
                            {show(a.district)} / {show(a.thana)}
                          </span>
                          <strong>{show(a.donors)}</strong>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {result && tab === "security" && (
                  <>
                    <Metrics data={options} />
                    <p>
                      Only failures recorded by Auth are counted. Backup and
                      restore dates are operator records. Check the provider for
                      authoritative logs.
                    </p>
                  </>
                )}
                {result && tab === "settings" && (
                  <form className={panel} onSubmit={submit("settings")}>
                    {Object.entries(settings).map(([key, title]) => (
                      <label className="block" key={key}>
                        {title}
                        <textarea
                          name={key}
                          className={input + " block w-full mt-1"}
                          rows={["terms", "privacy"].includes(key) ? 4 : 1}
                          defaultValue={String(options[key] ?? "")}
                          maxLength={key === "brand" ? 60 : 3000}
                        />
                      </label>
                    ))}
                    <div className="flex flex-wrap gap-4">
                      {Object.entries({
                        logo: ["Pulse", "Drop", "Heart"],
                        radius: ["5", "3", "10"],
                        maximum: ["10","5","3"],
                        registration: ["Open", "Closed"],
                        maintenance: ["Off", "On"],
                      }).map(([key, values]) => (
                        <label key={key}>
                          {key === "radius"
                            ? "Default Find Donors radius (km)"
                            : key==="maximum"?"Emergency maximum for new requests (km)":label(key)}{" "}
                          <Options
                            name={key}
                            values={values}
                            initial={String(options[key] ?? values[0])}
                          />
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-neutral-400">
                      Maintenance pauses new registrations. Existing emergencies
                      stay accessible. Reducing the maximum limits how many donors can receive new alerts.
                      SMTP credentials stay with the provider.
                    </p>
                    <button
                      className={primary}
                      disabled={busy || !session.strong}
                    >
                      Save settings
                    </button>
                  </form>
                )}
                {tab === "notifications" && (
                  <MailReport
                    enabled={
                      session.strong &&
                      session.role === "super" &&
                      !session.test
                    }
                  />
                )}
                {tab === "notifications" && (
                  <form onSubmit={submit("announce")} className={panel}>
                    <h2 className="font-semibold">
                      Send an in-app announcement
                    </h2>
                    <p className="text-xs text-neutral-400">
                      Incomplete targets unfinished donor registrations.
                      Eligible targets available donors outside cooldown. Review
                      the audience before sending.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Options
                        name="kind"
                        values={[
                          "Incomplete",
                          "Eligible",
                          "Blood group",
                          "Area",
                          "Donors",
                          "All",
                        ]}
                      />
                      <input
                        name="filter"
                        className={input}
                        placeholder="Blood group or area"
                      />
                    </div>
                    <textarea
                      name="text"
                      minLength={5}
                      maxLength={500}
                      required
                      placeholder="Announcement or reminder"
                      className={input + " w-full"}
                    />
                    <button
                      className={primary}
                      disabled={busy || !session.strong}
                    >
                      Review and send
                    </button>
                  </form>
                )}
                {Array.isArray(result) && (
                  <>
                    {rows.length === 0 && (
                      <p className={panel}>No matching records.</p>
                    )}
                    {rows.slice(0, 20).map((row, i) => {
                      const id = String(row.id);
                      return (
                        <article key={id + i} className={panel}>
                          <dl className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
                            {Object.entries(row).map(([k, value]) => (
                              <div key={k} className="min-w-0">
                                <dt className="text-xs text-neutral-400">
                                  {label(k)}
                                </dt>
                                <dd className="mt-1 [overflow-wrap:anywhere]">
                                  {show(value)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                          {tab === "users" && (
                            <div className="flex flex-wrap gap-2">
                              <form
                                onSubmit={submit(
                                  row.active ? "suspend" : "reactivate",
                                  id,
                                )}
                              >
                                <Options
                                  name="kind"
                                  values={
                                    row.active
                                      ? ["policy", "duplicate", "safety"]
                                      : ["resolved", "verified"]
                                  }
                                />
                                <button disabled={busy} className={btn}>
                                  {row.active ? "Suspend" : "Reactivate"}
                                </button>
                              </form>
                              <button
                                className={btn}
                                disabled={busy || !session.strong}
                                onClick={() => act("reset", id, {})}
                              >
                                Send password reset
                              </button>
                            </div>
                          )}
                          {tab === "requests" && (
                            <div className="flex gap-2 flex-wrap">
                              {[
                                "flag",
                                "review",
                                ...(full &&
                                ["open", "locked"].includes(String(row.status))
                                  ? ["cancel"]
                                  : []),
                              ].map((task) => (
                                <form key={task} onSubmit={submit(task, id)}>
                                  <Options
                                    name="kind"
                                    values={
                                      task === "review"
                                        ? ["verified", "resolved"]
                                        : ["duplicate", "policy", "safety"]
                                    }
                                  />
                                  <button
                                    className={btn}
                                    disabled={
                                      busy ||
                                      (task === "cancel" && !session.strong)
                                    }
                                  >
                                    {label(task)}
                                  </button>
                                </form>
                              ))}
                            </div>
                          )}
                          {tab === "tickets" && (
                            <form
                              className="flex flex-wrap gap-2"
                              onSubmit={submit("ticket", id)}
                            >
                              <Options
                                name="kind"
                                values={modes.tickets}
                                initial={String(row.state)}
                              />
                              <input
                                className={input + " grow"}
                                name="text"
                                required
                                minLength={2}
                                maxLength={800}
                                placeholder="Reply visible to member"
                              />
                              <button
                                className={primary}
                                disabled={busy || !session.strong}
                              >
                                Update ticket
                              </button>
                            </form>
                          )}
                          {tab === "roles" && row.staff_role !== "super" && (
                            <form onSubmit={submit("role", id)}>
                              <Options
                                name="kind"
                                values={[
                                  "admin",
                                  "moderator",
                                  "support",
                                  "analyst",
                                ]}
                                initial={String(row.staff_role)}
                              />
                              <button
                                className={btn}
                                disabled={busy || !session.strong}
                              >
                                Assign role
                              </button>
                            </form>
                          )}
                        </article>
                      );
                    })}
                    <div className="flex justify-between items-center">
                      <button
                        className={btn}
                        disabled={!page}
                        onClick={() => {
                          setPage(page - 1);
                          reload();
                        }}
                      >
                        Previous
                      </button>
                      Page {page + 1}
                      <button
                        className={btn}
                        disabled={rows.length < 21}
                        onClick={() => {
                          setPage(page + 1);
                          reload();
                        }}
                      >
                        Next
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </main>
        )}
      </div>
    </div>
  );
}

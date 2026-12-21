"use client";

import { useEffect, useRef, useState } from "react";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useVisiblePolling } from "@/lib/hooks/useVisiblePolling";
import type { UserRole } from "@/types/database.types";
import { moderate, overview, donorReport, incompleteReport, type IncompleteReport, type DonorReport, type Overview } from "./actions";

type Props = { user: { email: string; role: UserRole; fullName: string }; initial: Overview | null };
type Choice = { id: string; action: string };
const stamp = (value: string) => new Date(value).toLocaleString("en-GB", {
  timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short",
});
const ref = (id: string) => id.slice(0, 8);
const tabs = ["Requests", "Accounts", "Audit log", "Donor Management", "Incomplete Donor Profiles"];
const line = "flex flex-wrap justify-between items-center gap-3 py-4 border-t border-neutral-800";
const button = "rounded-lg border border-neutral-700 hover:border-rose-500 px-3 py-2 disabled:opacity-40 capitalize";
const messages = new Map(Object.entries({
  saved: "Saved and recorded in the audit log.",
  unchanged: "No change needed.",
  busy: "Suspension blocked. This account has an active emergency commitment, request or pending donation confirmation.",
  unavailable: "This record cannot be changed.",
}));

function IncompleteProfiles({ report }: { report: IncompleteReport | null }) {
  if (!report) return <p role="status">Waiting for donor profiles. Select Refresh to retry.</p>;
  return <section aria-label="Incomplete Donor Profiles" className="space-y-4">
    <div>
      <h2 className="text-lg font-semibold">Incomplete Donor Profiles ({report.total})</h2>
      <p className="text-neutral-400 text-xs">These accounts have not finished donor registration. Contact details are for admins only.</p>
    </div>
    {!report.entries.length && <p>{report.total ? "Return to the previous page." : "No incomplete donor profiles."}</p>}
    {report.entries.map(d => <article key={d.id} className="grid gap-3 sm:grid-cols-3 border-t border-neutral-800 pt-4">
      <div><p className="text-xs text-neutral-400">Name</p><h3 className="font-semibold break-all">{d.name || "Not provided"}</h3></div>
      <div><p className="text-xs text-neutral-400">Mobile</p><p className="tabular-nums break-all">{d.phone || "Not provided"}</p></div>
      <div><p className="text-xs text-neutral-400">Account created</p><p>{stamp(d.created_at)} Dhaka</p></div>
    </article>)}
  </section>;
}

function DonorManagement({ report }: { report: DonorReport | null }) {
  if (!report) return <p role="status">Waiting for donor data. Select Refresh to retry.</p>;
  return <section aria-label="Donor Management" className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {[["Registered donors", report.total], ["Today (Dhaka)", report.today],
        ["Available", report.available], ["Unavailable", report.total - report.available]].map(([label, n]) =>
        <div key={label} className="rounded-xl bg-black border border-neutral-800 p-3">
          <p className="text-xs text-neutral-400">{label}</p>
          <p className="text-2xl font-semibold mt-1 tabular-nums">{n}</p>
        </div>)}
    </div>
    <details className="rounded-xl border border-neutral-800 p-3">
      <summary className="cursor-pointer font-medium">Donors by area ({report.areas.length})</summary>
      <p className="text-xs text-neutral-400 my-2">Grouped by donor-entered area or landmark. Different spellings count separately.</p>
      <ul className="grid sm:grid-cols-2 gap-x-6 max-h-56 overflow-auto">
        {report.areas.map(a => <li key={a.area} className="flex justify-between gap-3 border-t border-neutral-800 py-2">
          <span className="break-all capitalize">{a.area}</span><strong>{a.n}</strong>
        </li>)}
      </ul>
    </details>
    <div>
      <h2 className="text-lg font-semibold">Latest registrations</h2>
      <p className="text-xs text-neutral-400">Admin access only. Sharing controls contact visibility in Find Donors. Unavailable includes paused, inactive and cooldown accounts.</p>
    </div>
    {!report.entries.length && <p>No registrations on this page.</p>}
    {report.entries.map(d => <article key={d.id} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 border-t border-neutral-800 pt-4">
      <div className="flex gap-3 items-center min-w-0">
        <span className="rounded-full shrink-0 bg-rose-500/15 text-rose-300 font-bold w-12 h-12 grid place-items-center">{d.blood_group}</span>
        <div className="break-all"><h3 className="font-semibold">{d.name}</h3><p className="tabular-nums text-neutral-300">{d.phone}</p></div>
      </div>
      <div className="break-all"><p className="capitalize">{d.area}</p><p className="text-xs text-neutral-400">{stamp(d.created_at)} Dhaka</p></div>
      <div className="flex items-center flex-wrap gap-3 lg:justify-end">
        <span className={d.available ? "text-emerald-400" : "text-amber-300"}>{d.available ? "Available" : "Unavailable"}</span>
        <span className="rounded-lg bg-neutral-900 px-2 py-1 text-xs">Sharing {d.sharing ? "On" : "Off"}</span>
      </div>
    </article>)}
  </section>;
}

export function AdminDashboardClient({ user, initial, startTab }: Props & {startTab:number}) {
  const [data, setData] = useState(initial);
  const [report, setReport] = useState<DonorReport | null>(null);
  const [pending, setPending] = useState<IncompleteReport | null>(null);
  const [tab, setTab] = useState(startTab);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  async function load(n = page, prefix = filter, view = tab) {
    const token = ++seq.current;
    if (view === 4) {
      const next = await incompleteReport(n).catch(() => null);
      if (token === seq.current) setPending(next);
      return !!next;
    }
    if (view === 3) {
      const next = await donorReport(n).catch(() => null);
      if (token === seq.current) setReport(next);
      return !!next;
    }
    const next = await overview(n, prefix).catch(() => null);
    if (token === seq.current) setData(next);
    return !!next;
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(0, "", startTab), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startTab]);
  useVisiblePolling({ intervalMs: 30000, enabled: !choice, onPoll: () => load() });
  function navigate(n: number, prefix = filter, view = tab) {
    setPage(n);
    setFilter(prefix);
    setData(null);
    setNotice("");
    setReport(null);
    setPending(null);
    void load(n, prefix, view);
  }
  function control(id: string, action: string) {
    return <button className={button} onClick={() => { setReason(""); setChoice({ id, action }); }}>{action}</button>;
  }
  async function save() {
    if (!choice || !reason || saving) return;
    setSaving(true);
    const result = await moderate(choice.id, choice.action, reason).catch(() => "failed");
    setNotice(messages.get(result) ?? "Could not verify the change. Check the audit log before retrying.");
    await load();
    setSaving(false);
    setChoice(null);
  }
  const total = data ? [data.requests, data.users, data.logs][tab]?.length ?? 0 : 0;
  const roster = tab === 4 ? pending : report;
  const worker = data?.worker;
  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar user={user} />
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 py-10 space-y-6 text-sm">
        <div className="flex flex-wrap gap-4 items-center justify-between">
          <div>
            <p className="uppercase tracking-widest font-bold text-rose-400 text-xs">System administration {data?.test && "· Test records"}</p>
            <h1 className="text-3xl font-bold mt-2">Emergency operations</h1>
          </div>
          <button className={button} onClick={() => void load()}>Refresh</button>
        </div>
        {data && <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[["Active requests", data.active], ["Flagged requests", data.flagged], ["Profiles", data.profiles], ["Suspended", data.suspended]].map(([name, value]) =>
              <div className="rounded-2xl border border-neutral-800 bg-neutral-950 p-4" key={name}>
                <p className="text-neutral-400">{name}</p><p className="text-3xl font-bold mt-2">{value}</p>
              </div>)}
          </div>
          <section className="rounded-xl border border-neutral-800 p-4 space-y-1">
            <h2 className="font-bold">Latest scheduler run</h2>
            {worker ? <p className="text-neutral-300">{stamp(worker.time)} Dhaka · {worker.result.replaceAll("_", " ")} · {worker.expanded} expanded · {worker.expired} expired · {worker.errors} failed</p>
              : <p>No run recorded.</p>}
          </section>
        </>}
        <section className="rounded-2xl border border-neutral-800 p-4 bg-neutral-950 space-y-4">
          <div className="flex gap-2 flex-wrap">
            {tabs.map((label, i) => <button key={label} aria-pressed={tab === i}
              className={button + (tab === i ? " bg-rose-700 text-white" : "")}
              onClick={() => { setTab(i); setQuery(""); navigate(0, "", i); }}>{label}</button>)}
          </div>
          {tab === 4 ? <IncompleteProfiles report={pending} /> : tab === 3 ? <DonorManagement report={report} /> : <>
          <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); navigate(0, query); }}>
            <input className="bg-black rounded-lg p-2 min-w-0 grow border border-neutral-700" aria-label="Reference prefix"
              placeholder="Filter by reference prefix" pattern="[0-9a-f\-]*" value={query} maxLength={36}
              onChange={e => setQuery(e.target.value.trim().toLowerCase())} />
            <button className={button}>Filter</button>
          </form>
          {notice && <p role="status" className="text-amber-200">{notice}</p>}
          {!data ? <p role="status">Waiting for verified data. Refresh if unavailable.</p> : <>
            {!total && <p>No matching records.</p>}
            {tab === 0 && data.requests.slice(0, 15).map(r => <article className={line} key={r.id}>
              <div>
                <p className="font-semibold">Request {ref(r.id)} · {r.status} · <span className={r.review === "flagged" ? "text-amber-300" : ""}>{r.review}</span></p>
                <p className="text-neutral-400">Owner {ref(r.requester_id)} · Stage {r.stage} · {r.commitments}/{r.capacity} active</p>
                <p className="text-neutral-400">Deadline {stamp(r.deadline)} Dhaka</p>
              </div>
              <div className="flex gap-2">{r.review !== "flagged" && control(r.id, "flag")}{r.review !== "reviewed" && control(r.id, "review")}</div>
            </article>)}
            {tab === 1 && data.users.slice(0, 15).map(u => <article key={u.id} className={line}>
              <p>{ref(u.id)} · {u.role} · {u.enabled ? "active" : u.managed ? "suspended" : "inactive"}</p>
              {u.enabled ? control(u.id, "suspend") : u.managed && control(u.id, "reactivate")}
            </article>)}
            {tab === 2 && data.logs.slice(0, 15).map(l => <article key={l.id} className={line}>
              <p>{l.action} · {ref(l.target_id)} · {l.reason}</p>
              <p className="text-neutral-400">Admin {l.admin_id ? ref(l.admin_id) : "removed"} · {stamp(l.created_at)} Dhaka</p>
            </article>)}
          </>}
          </>}
          <div className="flex flex-wrap gap-3 items-center justify-between">
            <button className={button} disabled={!page} onClick={() => navigate(page - 1)}>Previous</button>
            <span>Page {page + 1}</span>
            <button className={button} disabled={tab >= 3 ? (roster?.total ?? 0) <= (page + 1) * 15 : total <= 15} onClick={() => navigate(page + 1)}>Next</button>
          </div>
        </section>
        <Modal isOpen={!!choice} onClose={() => !saving && setChoice(null)} title="Confirm admin action" size="sm">
          <p className="break-all capitalize">{choice?.action} · {choice?.id}</p>
          <p className="mt-2 text-neutral-300">{choice?.action === "suspend" ? "Pauses account access. Active emergencies and pending confirmations block suspension."
            : choice?.action === "reactivate" ? "Restores account access." : "Only the review label changes. Emergency matching continues."}</p>
          <label className="block my-4">Reason
            <select className="block w-full bg-black rounded-lg p-3 mt-2" value={reason} onChange={e => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {["safety","duplicate","policy","verified","resolved"].map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
          <div className="flex gap-2 justify-end">
            <Button disabled={saving} variant="outline" onClick={() => setChoice(null)}>Cancel</Button>
            <Button disabled={saving || !reason} onClick={save}>{saving ? "Saving…" : "Confirm"}</Button>
          </div>
        </Modal>
      </main>
      <Footer />
    </div>
  );
}

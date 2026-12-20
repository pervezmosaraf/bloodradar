"use client";

import { useRef, useState } from "react";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useVisiblePolling } from "@/lib/hooks/useVisiblePolling";
import type { UserRole } from "@/types/database.types";
import { moderate, overview, type Overview } from "./actions";

type Props = { user: { email: string; role: UserRole; fullName: string }; initial: Overview | null };
type Choice = { id: string; action: string };
const stamp = (value: string) => new Date(value).toLocaleString("en-GB", {
  timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short",
});
const ref = (id: string) => id.slice(0, 8);
const tabs = ["Requests", "Accounts", "Audit log"];
const line = "flex flex-wrap justify-between items-center gap-3 py-4 border-t border-neutral-800";
const button = "rounded-lg border border-neutral-700 hover:border-rose-500 px-3 py-2 disabled:opacity-40 capitalize";
const messages = new Map(Object.entries({
  saved: "Saved and recorded in the audit log.",
  unchanged: "No change needed.",
  busy: "Suspension blocked. This account has an active emergency commitment, request or pending donation confirmation.",
  unavailable: "This record cannot be changed.",
}));

export function AdminDashboardClient({ user, initial }: Props) {
  const [data, setData] = useState(initial);
  const [tab, setTab] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  async function load(n = page, prefix = filter) {
    const token = ++seq.current;
    const next = await overview(n, prefix).catch(() => null);
    if (token === seq.current) setData(next);
    return !!next;
  }
  useVisiblePolling({ intervalMs: 30000, enabled: !choice, onPoll: () => load() });
  function navigate(n: number, prefix = filter) {
    setPage(n);
    setFilter(prefix);
    setData(null);
    setNotice("");
    void load(n, prefix);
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
  const total = data ? [data.requests, data.users, data.logs][tab].length : 0;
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
              onClick={() => { setTab(i); setQuery(""); navigate(0, ""); }}>{label}</button>)}
          </div>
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
          <div className="flex flex-wrap gap-3 items-center justify-between">
            <button className={button} disabled={!page} onClick={() => navigate(page - 1)}>Previous</button>
            <span>Page {page + 1}</span>
            <button className={button} disabled={total <= 15} onClick={() => navigate(page + 1)}>Next</button>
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

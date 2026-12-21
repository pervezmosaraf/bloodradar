"use client";
import { MemberCenter } from "./MemberCenter";

import { useRef, useState } from "react";
import { Bell, RefreshCw } from "lucide-react";
import { useVisiblePolling } from "@/lib/hooks/useVisiblePolling";
import { loadInbox, markRead, type Notice } from "./inbox";

const labels = new Map(Object.entries({
  accepted: "A donor accepted your request",
  filled: "All donor places are filled",
  withdrawn: "A donor withdrew from your request",
  reported: "Donation reported. Review and confirm below.",
  confirmed: "Donation confirmed. Your cooldown has started.",
  completed: "All donations confirmed. Request completed.",
  expired: "Request expired",
  cancelled: "Request cancelled",
  expanded_2: "Donor search expanded to 5 km",
  expanded_3: "Donor search expanded to 10 km",
  emergency_alert: "Nearby blood request",
  stage_expansion: "Blood request in your area",
  closed_alert: "This alert is no longer open",
  request_locked: "All donor places are filled",
  donation_confirmed: "Donation confirmed",
}));

export function Inbox({ initial }: { initial: Notice[] | null }) {
  const [items, setItems] = useState(initial ?? []);
  const [failed, setFailed] = useState(initial === null);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const writing = useRef(false);
  async function refresh() {
    const version = ++generation.current;
    try {
      const rows = await loadInbox();
      if (version !== generation.current) return true;
      if (rows) setItems(rows);
      setFailed(!rows);
      return !!rows;
    } catch {
      if (version === generation.current) setFailed(true);
      return false;
    }
  }
  const { isPolling, triggerNow } = useVisiblePolling({
    intervalMs: 20000, onPoll: () => writing.current ? Promise.resolve(true) : refresh(),
  });
  async function read(ids: string[]) {
    if (writing.current) return;
    writing.current = true;
    generation.current++;
    setSaving(true);
    try {
      if (await markRead(ids)) await refresh();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  const unread = items[0]?.unread ?? 0;
  return (<>
    <MemberCenter />
    <section className="rounded-2xl border border-neutral-800 bg-neutral-950 text-sm">
      <details>
        <summary className="cursor-pointer p-4 font-semibold text-neutral-100">
          <Bell aria-hidden className="inline mx-2 size-4 text-rose-400" />
          Notifications
          <span aria-live="polite" className={unread ? "ml-3 text-rose-300" : "ml-3 text-neutral-400"}>
            {unread} unread
          </span>
          {failed && <span className="ml-3 text-amber-300">Sync failed</span>}
        </summary>
        <div className="px-4 pb-3">
          <div className="flex flex-wrap justify-between gap-3 items-center py-2">
            <button className="text-neutral-300 py-2" disabled={saving || isPolling} onClick={() => void triggerNow()}>
              <RefreshCw aria-hidden className="inline mr-2 size-4" />Refresh
            </button>
            {unread > 0 && <button disabled={saving} className="text-rose-300 py-2"
              onClick={() => void read(items.filter(n => !n.is_read).map(n => n.id))}>Mark displayed as read</button>}
          </div>
          {failed && <p role="alert">Could not sync notifications. Refresh to retry.</p>}
          {!failed && !items.length && <p className="py-3 text-neutral-400">No notifications yet.</p>}
          {items.length === 30 && <p className="text-neutral-400">Showing 30 notifications, unread first.</p>}
          <ul className="max-h-80 overflow-y-auto divide-y divide-neutral-800">
            {items.map(n => (
              <li key={n.id} className="flex flex-wrap justify-between gap-2 py-3 items-center">
                <div className={n.is_read ? "text-neutral-400" : "text-white font-semibold"}>
                  {labels.get(n.kind) ?? "Account update"}
                  <div className="mt-1 font-normal text-xs text-neutral-400">
                    {n.request_id && "Request " + n.request_id.slice(0, 8) + " · "}
                    <time dateTime={n.created_at}>{new Date(n.created_at).toLocaleString("en-GB", {
                      timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short",
                    })} Dhaka</time>
                  </div>
                </div>
                {!n.is_read && <button disabled={saving} className="py-2 text-rose-300"
                  onClick={() => void read([n.id])}>Mark as read</button>}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </section></>
  );
}

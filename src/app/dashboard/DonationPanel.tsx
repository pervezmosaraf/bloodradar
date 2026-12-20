"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { type Donation, recordDonation } from "./donations";

const format = (date: string) => new Date(date).toLocaleString("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka",
});

export function DonationPanel({ rows, donor }: { rows: Donation[] | null; donor: boolean }) {
  const [choice, choose] = useState<Donation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!rows) return <p role="alert">Donation history could not load. Refresh to retry.</p>;
  if (!rows.length) return null;
  const title = donor ? "I donated blood" : "Confirm donation";
  async function save() {
    if (!choice || busy) return;
    setBusy(true);
    try {
      if (await recordDonation(choice.response_id, donor ? "report" : "confirm")) {
        window.location.reload();
        return;
      }
    } catch {
      // The server may have committed before the connection dropped.
    }
    setBusy(false);
    setError(true);
  }
  return (
    <section className="rounded-2xl border border-neutral-800 bg-neutral-950 p-5 space-y-3">
      <h2 className="font-bold text-lg text-white">Donation confirmation &amp; history</h2>
      {rows.map(row => (
        <div key={row.response_id} className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 pt-3">
          <div className="min-w-0 text-sm space-y-1">
            <p className="font-semibold text-white">{row.hospital_name} · Request {row.request_id.slice(0, 8)}</p>
            {!donor && <p className="text-neutral-200">{row.volunteer}</p>}
            {row.reported_at && <p className="text-neutral-400">Reported {format(row.reported_at)} Dhaka time</p>}
            {row.confirmed_at ? <p className="text-emerald-300">Confirmed · 1 unit · {format(row.confirmed_at)} Dhaka time</p>
              : <p className="text-amber-200">{row.reported_at ? "Awaiting requester confirmation" : "Report only after donating."}</p>}
          </div>
          {!row.confirmed_at && (donor ? !row.reported_at : !!row.reported_at) &&
            <Button onClick={() => { choose(row); setError(false); }}>{title}</Button>}
        </div>
      ))}
      <Modal isOpen={!!choice} onClose={() => !busy && choose(null)} title={title + "?"} size="sm">
        <p className="font-semibold">{choice?.hospital_name} · {choice?.volunteer}</p>
        <p className="my-4 text-sm text-neutral-300">{donor
          ? "Report one unit only if you already donated. You cannot withdraw this report. History and cooldown start when the requester confirms."
          : "Confirm only if this volunteer donated one unit. This permanently records the donation and starts the donor’s cooldown."}</p>
        {error && <p role="alert">Unable to verify this change. Refresh to check the latest status.</p>}
        <div className="flex gap-3 flex-wrap justify-end">
          <Button disabled={busy} variant="outline" onClick={() => choose(null)}>Go back</Button>
          <Button disabled={busy} onClick={save}>{busy ? "Saving…" : donor ? "Submit report" : "Yes, confirm"}</Button>
        </div>
      </Modal>
    </section>
  );
}

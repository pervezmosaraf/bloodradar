"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import type { DonorEmergencyAlert } from "@/lib/services/donorAlerts";
import { respondToRequest } from "./actions";

const titles = {
  accept: "Accept request",
  decline: "Decline request",
  withdraw: "Withdraw commitment",
};

export function ResponseControls({ reported, alert, busy, pending, onSubmit }: {
  reported: boolean;
  alert: DonorEmergencyAlert;
  busy: boolean;
  pending: boolean;
  onSubmit: (id: string, action: Parameters<typeof respondToRequest>[1]) => Promise<void>;
}) {
  const [choice, setChoice] = useState<keyof typeof titles | null>(null);
  const accepted = alert.response_status === "accepted";
  return (
    <div className="space-y-2">
      {accepted ? (
        <div className="flex items-center justify-between flex-wrap gap-3 rounded-xl p-3 bg-emerald-500/10 border border-emerald-500/25">
          <div className="text-xs text-emerald-200">
            <p className="font-bold text-sm">You accepted this request</p>
            <p>The requester can contact you until the request closes.</p>
          </div>
          {!reported && <Button disabled={pending} variant="outline" size="sm" onClick={() => setChoice("withdraw")}>
            Withdraw commitment
          </Button>}
        </div>
      ) : (
        <>
          {busy && <p className="text-xs text-amber-300">You already have an active commitment.</p>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || pending} onClick={() => setChoice("accept")}>Accept request</Button>
            <Button disabled={pending} variant="outline" onClick={() => setChoice("decline")}>Decline</Button>
          </div>
        </>
      )}
      <Modal isOpen={choice !== null} onClose={() => setChoice(null)}
        title={choice ? titles[choice] + "?" : ""} size="sm">
        <p className="text-sm font-semibold break-words">{alert.hospital_name} · {alert.blood_group}</p>
        <p className="mt-3 text-sm text-neutral-300">
          {choice === "accept"
            ? "The requester will see your name, blood group and phone number. You can commit to one request at a time. Hospital screening is still required."
            : choice === "withdraw"
            ? "Your place will be released. You cannot accept this request again."
            : "This alert will be removed. You cannot accept this request later."}
        </p>
        <div className="flex flex-wrap gap-2 mt-5 justify-end">
          <Button variant="outline" onClick={() => setChoice(null)}>Go back</Button>
          <Button disabled={!choice || pending || (choice === "accept" && busy)}
            onClick={() => {
              if (!choice) return;
              setChoice(null);
              void onSubmit(alert.request_id, choice);
            }}>Confirm {choice === "accept" ? "acceptance" : choice === "withdraw" ? "withdrawal" : "decline"}</Button>
        </div>
      </Modal>
    </div>
  );
}

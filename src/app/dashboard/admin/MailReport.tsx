"use client";
import { useState } from "react";
import { deliveryReport } from "./actions";

export function MailReport() {
  const [status, set] = useState("");
  return (
    <section className="rounded-xl border border-neutral-800 p-4">
      <h2 className="font-semibold">Brevo email delivery · last 7 days</h2>
      <p className="my-2 text-neutral-400">
        Provider-wide totals for the Super Admin.
      </p>
      <button
        disabled={status === "Checking…"}
        className="rounded border border-neutral-700 p-2 disabled:opacity-50"
        onClick={async () => {
          set("Checking…");
          try {
            set(await deliveryReport());
          } catch {
            set("Dashboard request failed. Refresh and sign in again.");
          }
        }}
      >
        Check delivery
      </button>
      <p role="status">{status}</p>
    </section>
  );
}

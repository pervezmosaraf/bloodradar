"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export function DirectorySharing() {
  const [shared, setShared] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);

  async function sync(value: boolean | null) {
    setBusy(true);
    setFailed(false);
    try {
      const { data, error } = await createClient().rpc("my_directory_sharing", { p_share: value });
      if (error || typeof data !== "boolean") throw new Error();
      setShared(data);
    } catch {
      setShared(null);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => void sync(null), 0);
    return () => clearTimeout(timer);
  }, []);

  return (
    <section className="rounded-xl border border-neutral-700 p-4 space-y-2">
      <h3 className="text-sm font-semibold">Contact details in Find Donors</h3>
      <p id="sharing-info" className="text-xs leading-relaxed text-neutral-300">
        When you’re available, sharing lets anyone signed in see your full name and mobile number
        and call you before you accept a request. Turn it off to hide them from future searches.
      </p>
      {failed && <p role="alert">Could not verify sharing. Check again before leaving.</p>}
      {shared === null ? (
        <button type="button" disabled={busy} onClick={() => sync(null)}>
          {busy ? "Checking…" : "Check again"}
        </button>
      ) : (
        <button type="button" role="switch" aria-checked={shared} aria-describedby="sharing-info"
          className={`rounded-lg px-3 py-2 text-sm font-semibold ${shared ? "bg-emerald-800" : "bg-neutral-800"}`}
          disabled={busy} onClick={() => sync(!shared)}>
          Share my name and mobile number <span aria-hidden="true"> · {busy ? "Saving…" : shared ? "On" : "Off"}</span>
        </button>
      )}
    </section>
  );
}

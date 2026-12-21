"use client";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
type Center = {
  messages: { message: string; created_at: string }[] | null;
  region: { district: string; thana: string } | null;
  tickets:
    | { category: string; state: string; body: string; reply: string }[]
    | null;
};
const input = "border border-neutral-700 rounded-lg bg-black p-2 w-full";
export function MemberCenter() {
  const [data, set] = useState<Center | null>(null),
    [note, say] = useState(""),
    [busy, lock] = useState(false);
  async function update(task: string, form?: HTMLFormElement) {
    lock(true);
    say("");
    try {
      const fields = form ? Object.fromEntries(new FormData(form)) : {};
      const { data, error } = await createClient().rpc("member_center", {
        task,
        ...fields,
      });
      if (error) throw error;
      set(data);
      if (task === "ticket") form?.reset();
      if (form) say("Saved.");
    } catch {
      say(
        "Unable to update. Check your session or retry later. Up to five tickets per hour.",
      );
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void update("read"), 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section className="space-y-3 text-sm">
      {data?.messages?.[0] && (
        <p className="rounded-xl p-3 bg-rose-500/10 text-rose-200 break-words">
          {data.messages[0].message}
        </p>
      )}
      <details className="rounded-2xl border border-neutral-800 p-4 bg-neutral-950 space-y-3">
        <summary className="font-semibold cursor-pointer">
          Announcements, support &amp; area
        </summary>
        <button disabled={busy} onClick={() => update("read")}>
          Refresh
        </button>
        {data?.messages?.map((m, i) => (
          <p key={i} className="break-words">
            {m.message} · {new Date(m.created_at).toLocaleDateString()}
          </p>
        ))}
        {data && (
          <form
            key={JSON.stringify(data.region)}
            className="grid gap-2 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              void update("region", e.currentTarget);
            }}
          >
            <input
              className={input}
              name="kind"
              aria-label="District"
              placeholder="District (optional)"
              defaultValue={data.region?.district ?? ""}
              maxLength={60}
            />
            <input
              className={input}
              name="body_text"
              aria-label="Thana"
              placeholder="Thana (optional)"
              defaultValue={data.region?.thana ?? ""}
              maxLength={60}
            />
            <button className={input} disabled={busy}>
              Save area for coverage reports
            </button>
          </form>
        )}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void update("ticket", e.currentTarget);
          }}
        >
          <label>
            Contact the team
            <select name="kind" className={input}>
              {[
                "Support",
                "Complaint",
                "Donor report",
                "Requester report",
                "Feedback",
                "Donation dispute",
                "Deletion request",
              ].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <textarea
            name="body_text"
            className={input}
            placeholder="Describe your issue and include a reference if needed. Omit private medical details and passwords."
            required
            minLength={5}
            maxLength={800}
          />
          <button className="bg-rose-700 px-4 py-2 rounded-lg" disabled={busy}>
            Submit ticket
          </button>
        </form>
        <p role="status">{note}</p>
        {data?.tickets?.map((t, i) => (
          <article
            key={i}
            className="border-t border-neutral-800 py-2 break-words"
          >
            <strong>
              {t.category} · {t.state}
            </strong>
            <p>{t.body}</p>
            {t.reply && <p className="text-teal-300">{t.reply}</p>}
          </article>
        ))}
      </details>
    </section>
  );
}

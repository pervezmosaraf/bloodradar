"use client";
import { useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import Link from "next/link";
function recoveryClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: {
        storageKey: "br-recovery",
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: true,
        flowType: "implicit",
      },
    },
  );
}
export default function Recovery() {
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [db, set] = useState<ReturnType<typeof recoveryClient> | null>(null),
    [message, say] = useState(
      "Open the recovery link in your email to continue.",
    );
  useEffect(() => {
    const timer = setTimeout(() => {
      if (new URLSearchParams(location.hash.slice(1)).has("error") || new URLSearchParams(location.search).has("error")) {
        history.replaceState(null, "", location.pathname);
        say("This link is invalid or expired. Request a new link on the sign-in page.");
        return;
      }
      const instance = recoveryClient();
      instance.auth.onAuthStateChange((event, session) => {
        if (event === "PASSWORD_RECOVERY" && session) {
          set(instance);
          say("Choose a new password of at least 12 characters. Enter it twice and select Change password.");
        }
      });
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main className="mx-auto max-w-md mt-24 p-6 text-white space-y-5">
      <h1 className="text-2xl font-bold">Reset password</h1>
      <p role="status">{message}</p>
      {db && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            if (form.get("password") !== form.get("repeat")) {
              say("Passwords do not match.");
              return;
            }
            setSaving(true);
            try {
              const { error } = await db.auth.updateUser({ password: String(form.get("password")) });
              if (error) {
                say(error.code === "same_password" ? "Use a different password." : "Could not change the password. Try a stronger password or request a fresh link.");
                return;
              }
              set(null);
              setCompleted(true);
              say("Password changed. Sign in again.");
              await db.auth.signOut({ scope: "local" }).catch(() => {});
            } catch {
              say("Could not verify the change. Check your connection and try signing in.");
            } finally {
              setSaving(false);
            }
          }}
          className="space-y-3"
        >
          {["password", "repeat"].map((n) => (
            <input
              type="password"
              className="p-3 rounded bg-neutral-900 block w-full"
              key={n}
              name={n}
              placeholder={
                n === "repeat" ? "Confirm new password" : "New password"
              }
              autoComplete="new-password"
              minLength={12}
              required
            />
          ))}
          <button disabled={saving} className="p-3 rounded bg-rose-700">{saving ? "Saving…" : "Change password"}</button>
        </form>
      )}
      {!db && <Link className="block text-rose-300 underline" href="/login">
        {completed ? "Sign in with your new password" : "Sign in or request a fresh reset link"}
      </Link>}
      {!db && <Link className="block underline" href="/admin/login">Admin sign-in</Link>}
    </main>
  );
}

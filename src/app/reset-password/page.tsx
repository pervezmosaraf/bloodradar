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
  const [db, set] = useState<ReturnType<typeof recoveryClient> | null>(null),
    [message, say] = useState(
      "Open the recovery link in your email to continue.",
    );
  useEffect(() => {
    const timer = setTimeout(() => {
      const instance = recoveryClient();
      instance.auth.onAuthStateChange((event, session) => {
        if (event === "PASSWORD_RECOVERY" && session) {
          set(instance);
          say("Choose a new password.");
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
            const { error } = await db.auth.updateUser({
              password: String(form.get("password")),
            });
            if (error) {
              say(
                "Unable to change password. Check the link or try a stronger password.",
              );
              return;
            }
            await db.auth.signOut({ scope: "local" });
            set(null);
            say("Password changed. Sign in again.");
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
          <button className="p-3 rounded bg-rose-700">Change password</button>
        </form>
      )}
      <Link className="block" href="/login">
        Sign in
      </Link>
    </main>
  );
}

"use client";

import React, { useState } from "react";
import Link from "next/link";
import { createClient as recoveryClient } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { createClient, isSupabaseClientConfigured } from "@/lib/supabase/client";
import { AccountUnavailable } from "@/components/ui/AccountUnavailable";
import { LogIn, Lock, Mail, AlertCircle, Loader2 } from "lucide-react";

export default function SignInForm({ adminOnly = false }: { adminOnly?: boolean }) {
  const router = useRouter();
  const supabase = createClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  async function requestReset() {
    const address = email.trim();
    setNotice("");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError("Enter your account email above to request a reset link.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const client = recoveryClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
        auth: { storageKey: "br-reset-request", flowType: "implicit", persistSession: false, detectSessionInUrl: false, autoRefreshToken: false },
      });
      const { error } = await client.auth.resetPasswordForEmail(address, {
        redirectTo: new URL("/reset-password", window.location.origin).href,
      });
      if (error) throw error;
      setNotice("If the account exists, check Inbox and Spam. Open only the newest reset email and choose a new password.");
    } catch {
      setError("Unable to request a reset right now. Please wait a minute and try again.");
    } finally {
      setSending(false);
    }
  }
  const isMissingSupabase = !isSupabaseClientConfigured();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isMissingSupabase) return;

    if (!email.trim() || !password) {
      setError("Please provide both email address and password.");
      return;
    }

    setIsSubmitting(true);

    try {
      // Validate staff credentials in memory before replacing any existing member session.
      const authClient = adminOnly ? recoveryClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        { auth: { storageKey: "br-staff-login", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
      ) : supabase;
      const { data, error: authError } = await authClient.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (authError) {
        if (
          authError.message.toLowerCase().includes("invalid login credentials") ||
          authError.message.toLowerCase().includes("invalid grant")
        ) {
          setError("Invalid email or password. Please verify your credentials and try again.");
        } else if (authError.message.toLowerCase().includes("email not confirmed")) {
          setError(
            "Your email address has not been confirmed yet. Please check your inbox for the activation link."
          );
        } else if (authError.message.toLowerCase().includes("fetch failed") || authError.message.toLowerCase().includes("failed to fetch")) {
          setError("We couldn’t connect. Check your internet connection and try again.");
        } else {
          setError("Sign in failed. Please try again.");
        }
        setIsSubmitting(false);
        return;
      }

      const user = data.user;
      if (!user) {
        setError("Unable to authenticate user session.");
        setIsSubmitting(false);
        return;
      }

      // Query user role from profiles table
      const { data: profile } = await authClient
        .from("profiles")
        .select("role, is_active")
        .eq("id", user.id)
        .maybeSingle();

      if (!profile?.is_active || !["admin", "donor", "requester"].includes(profile.role)) {
        await authClient.auth.signOut({ scope: "local" });
        setError("Unable to verify an active account. Please retry or contact support.");
        setIsSubmitting(false);
        return;
      }
      const userRole = profile.role;
      if (adminOnly) {
        if (userRole !== "admin") {
          await authClient.auth.signOut({ scope: "local" });
          setError("This is a " + userRole + " account. Use your separate administrator email and password.");
          setPassword("");
          setIsSubmitting(false);
          return;
        }
        const saved = await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        if (saved.error || saved.data.user?.id !== user.id) {
          setError("Could not save your admin session. Allow site cookies and retry.");
          setIsSubmitting(false);
          return;
        }
        window.location.replace("/dashboard/admin");
        return;
      }

      // Role-based redirect
      if (userRole === "donor") {
        router.push("/dashboard/donor");
      } else if (userRole === "admin") {
        router.push("/dashboard/admin");
      } else {
        router.push("/dashboard/requester");
      }
      router.refresh();
    } catch {
      setError("An unexpected error occurred during sign in.");
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar />

      <main className="flex-1 max-w-md w-full mx-auto px-4 py-16 flex flex-col justify-center">
        <Card className="shadow-2xl border-neutral-800">
          <CardHeader className="text-center">
            <div className="w-12 h-12 rounded-full bg-brand-500/15 text-brand-400 border border-brand-500/30 flex items-center justify-center mx-auto mb-2 shadow-inner">
              <LogIn className="w-6 h-6" />
            </div>
            <CardTitle className="text-2xl font-bold text-white">{adminOnly ? "Admin sign-in" : "Sign in to BloodRadar"}</CardTitle>
            <CardDescription>
              {adminOnly ? "Use your administrator account. Donor and requester accounts cannot access this dashboard." : "Access your donor or requester portal to manage emergency response actions."}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-2">
            {isMissingSupabase ? <AccountUnavailable action="Sign-in" /> : (
              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                {error && (
                  <div className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-300 flex items-start gap-2.5 animate-shake">
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <span role="alert" className="flex-1 font-medium leading-relaxed">{error}</span>
                  </div>
                )}

                <Input
                  label="Email Address"
                  type="email"
                  autoComplete="username"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  required
                  leftIcon={<Mail className="w-4 h-4 text-neutral-500" />}
                />

                <Input
                  label="Password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError(null);
                  }}
                  required
                  leftIcon={<Lock className="w-4 h-4 text-neutral-500" />}
                />

                <Button
                  type="submit"
                  variant="primary"
                  fullWidth
                  size="md"
                  disabled={isSubmitting || sending}
                  className="font-bold text-sm shadow-md"
                >
                  {isSubmitting ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Signing in...
                    </span>
                  ) : (
                    "Sign In"
                  )}
                </Button>

                <div className="space-y-2 text-sm">
                  <button className="text-rose-300 underline" type="button" disabled={sending || isSubmitting} onClick={requestReset}>
                    {sending ? "Requesting…" : "Forgot password? Send reset link"}
                  </button>
                  <p className="text-xs text-neutral-400">Use the exact account email. If your admin address includes +admin, keep it before the @ sign.</p>
                  {notice && <p role="status" className="text-emerald-300">{notice}</p>}
                </div>
                {adminOnly ? <Link href="/login" className="block text-center text-sm underline">Member sign-in</Link> :
                <div className="pt-4 border-t border-neutral-800 text-center text-xs text-neutral-400 space-y-2">
                  <Link href="/admin/login" className="text-white underline">Admin sign-in</Link>
                  <p>
                    Don&apos;t have an account?{" "}
                    <Link href="/register" className="font-semibold text-brand-400 hover:underline">
                      Create Requester Account
                    </Link>
                  </p>
                  <p>
                    Want to save lives?{" "}
                    <Link href="/become-a-donor" className="font-semibold text-emerald-400 hover:underline">
                      Register as Blood Donor
                    </Link>
                  </p>
                </div>}
              </form>
            )}
          </CardContent>
        </Card>
      </main>

      <Footer />
    </div>
  );
}

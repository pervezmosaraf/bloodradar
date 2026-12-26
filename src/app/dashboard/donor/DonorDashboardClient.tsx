"use client";
import { DirectorySharing } from "./DirectorySharing";

import { Inbox } from "../NotificationInbox";
import type { Notice } from "../inbox";

import { DonationPanel } from "../DonationPanel";
import { type Donation, donationProgress } from "../donations";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { CooldownRing } from "@/components/ui/CooldownRing";
import { CountdownTimer } from "@/components/ui/CountdownTimer";
import { useVisiblePolling } from "@/lib/hooks/useVisiblePolling";
import { DonorEmergencyAlert } from "@/lib/services/donorAlerts";
import { ResponseControls } from "./ResponseControls";
import { getDonorAlertsAction, respondToRequest, setBroadcastAvailability } from "./actions";
import { UserRole } from "@/types/database.types";
import {
  Heart,
  Activity,
  ShieldCheck,
  Search,
  AlertCircle,
  ArrowRight,
  MapPin,
  Radio,
  RefreshCw,
  AlertTriangle,
  Clock,
  Droplets,
  Lock,
} from "lucide-react";

export interface DonorRecord {
  id: string;
  profile_id: string;
  blood_group: string;
  is_available: boolean;
  address_text: string;
  last_donation_date: string | null;
  cooldown_ends_at: string | null;
  is_demo: boolean;
}

export interface DonorDashboardClientProps {
  initialInbox: Notice[] | null;
  initialProgress: Donation[] | null;
  initialNowMs: number;
  user: {
    email: string;
    role: UserRole;
    fullName: string;
  };
  donorProfile: DonorRecord | null;
  donorError: string | null;
  initialAlerts: DonorEmergencyAlert[];
  initialCompletedCount: number;
  initialAlertsError: string | null;
}

function getUrgencyBadge(deadlineIso: string, nowMs: number) {
  const diffMs = new Date(deadlineIso).getTime() - nowMs;
  if (diffMs < 30 * 60 * 1000) {
    return (
      <Badge variant="danger" size="sm" dot pulse>
        Critical Urgency
      </Badge>
    );
  }
  if (diffMs < 2 * 60 * 60 * 1000) {
    return (
      <Badge variant="warning" size="sm">
        Urgent
      </Badge>
    );
  }
  return (
    <Badge variant="info" size="sm">
      Active Emergency
    </Badge>
  );
}

export function DonorDashboardClient({
  initialInbox,
  initialProgress,
  initialNowMs,
  user,
  donorProfile,
  donorError,
  initialAlerts,
  initialCompletedCount,
  initialAlertsError,
}: DonorDashboardClientProps) {
  const [alerts, setAlerts] = useState<DonorEmergencyAlert[]>(initialAlerts);
  const [completedCount, setCompletedCount] = useState<number>(initialCompletedCount);
  const [alertsError, setAlertsError] = useState<string | null>(initialAlertsError);
  const [mounted, setMounted] = useState(false);
  // The first client render must match the server even across a second or deadline.
  const [progress, setProgress] = useState(initialProgress);
  const [nowMs, setNowMs] = useState(initialNowMs);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setMounted(true);
      setNowMs(Date.now());
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // Keep reactive clock while active alerts exist so expired alerts disappear smoothly
  useEffect(() => {
    if (alerts.length === 0) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [alerts.length]);

  const pollDonorAlerts = useCallback(async (): Promise<boolean> => {
    try {
      const result = await getDonorAlertsAction();
      if (result.error) {
        setAlertsError(result.error);
        return false;
      }
      setAlerts(result.alerts);
      setProgress(await donationProgress());
      setCompletedCount(result.completedDonationsCount);
      setAlertsError(null);
      setNowMs(Date.now());
      return true;
    } catch {
      setAlertsError("Network error while checking nearby emergency alerts. Retrying automatically.");
      return false;
    }
  }, []);

  // Poll continuously while tab is visible (even when list is currently empty) for active registered donors
  const { isPolling: isRefreshing, lastSyncedAt, triggerNow } = useVisiblePolling({
    intervalMs: 15000,
    maxBackoffMs: 120000,
    enabled: Boolean(donorProfile) && !donorError,
    onPoll: pollDonorAlerts,
  });

  const [savingAvailability, setSavingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState(false);
  async function changeAvailability() {
    if (!donorProfile || savingAvailability) return;
    setSavingAvailability(true);
    setAvailabilityError(false);
    try {
      if (await setBroadcastAvailability(!donorProfile.is_available)) {
        window.location.reload();
        return;
      }
    } catch {
      // A lost response can follow a successful write.
    }
    setAvailabilityError(true);
    setSavingAvailability(false);
  }

  const [responding, setResponding] = useState(false);
  const [responseNotice, setResponseNotice] = useState("");
  async function handleResponse(id: string, action: Parameters<typeof respondToRequest>[1]) {
    if (responding) return;
    setResponding(true);
    setResponseNotice("Updating your response…");
    try {
      setResponseNotice(await respondToRequest(id, action));
    } catch {
      setResponseNotice("Could not confirm your response. Refresh to check your commitment.");
    } finally {
      await pollDonorAlerts();
      setResponding(false);
    }
  }

  const handleAlertExpire = useCallback(() => {
    setNowMs(Date.now());
    void triggerNow();
  }, [triggerNow]);

  // Exclude alerts whose server deadline has already passed in client view while sync clears them
  const activeAlerts = alerts.filter((a) => {
    const dlMs = new Date(a.deadline).getTime();
    return Number.isFinite(dlMs) && dlMs > nowMs;
  });

  // Calculate cooldown days remaining only when a confirmed donor record exists
  let remainingCooldownDays = 0;
  const cooldown = progress?.find(row => row.cooldown_until)?.cooldown_until ?? donorProfile?.cooldown_ends_at;
  if (cooldown) {
    const diff = new Date(cooldown).getTime() - nowMs;
    if (diff > 0) {
      remainingCooldownDays = Math.ceil(diff / (1000 * 60 * 60 * 24));
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar user={user} />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8 [overflow-wrap:anywhere]">
        <Inbox initial={initialInbox} />
        <DonationPanel rows={progress} donor={true} />
        {/* Welcome Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0d0d10] p-6 rounded-2xl border border-neutral-800 shadow-lg">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xl sm:text-2xl font-extrabold text-white">
                Welcome, {user.fullName}
              </span>
              {donorProfile ? (
                <Badge variant="danger" size="md">
                  Blood Group: {donorProfile.blood_group}
                </Badge>
              ) : (
                <Badge variant="warning" size="md">
                  Profile Incomplete
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-neutral-400">
              {donorProfile
                ? "Manage nearby alerts, commitments and donation history."
                : "Complete your donor registration details to activate emergency proximity broadcasts."}
            </p>
            <Link href="/dashboard/profile" className="inline-flex items-center py-2 text-sm font-semibold text-brand-400 hover:underline">
              My Profile →
            </Link>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap shrink-0">
            <Link href="/find-donors">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                <Search className="w-3.5 h-3.5" />
                Find Donors
              </Button>
            </Link>
          </div>
        </div>

        {/* Database Error State */}
        {donorError && (
          <div
            role="alert"
            className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-sm text-red-200 flex items-start gap-3"
          >
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-red-300">Unable to Load Donor Profile</p>
              <p className="text-xs text-red-200/90">
                A database error occurred while reading your donor record ({donorError}). Please refresh the page or try again shortly.
              </p>
            </div>
          </div>
        )}

        {/* Complete Donor Profile State (when no donor record exists and no DB error) */}
        {!donorError && !donorProfile && (
          <Card className="border-amber-500/30">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2 text-white">
                <MapPin className="w-5 h-5 text-amber-400" />
                Complete Donor Profile
              </CardTitle>
              <CardDescription>
                Your account is registered, but your blood group, medical eligibility declaration, and coverage area have not been saved in the donor registry yet.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="text-xs text-neutral-400 leading-relaxed max-w-xl">
                Add your blood group, landmark area, and coverage pin on the Dhaka map to receive nearby emergency alerts.
              </p>
              <Link href="/become-a-donor">
                <Button variant="primary" size="sm" className="gap-2 shrink-0 font-semibold">
                  Complete Donor Profile
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
            </CardContent>
          </Card>
        )}

        {/* Confirmed Donor Dashboard Grid */}
        {donorProfile && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {/* Cooldown Ring Card */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Activity className="w-4 h-4 text-brand-500" />
                    Donation cooldown
                  </CardTitle>
                  <CardDescription>
                    Enforces medical safety between whole blood donations.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col items-center justify-center pt-2 pb-6">
                  <CooldownRing initialNowMs={initialNowMs} cooldownEndsAt={cooldown ?? null} size={150} />
                </CardContent>
              </Card>

              {/* Availability Status Card */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    Availability Status
                  </CardTitle>
                  <CardDescription>
                    Controls whether you receive emergency broadcasts.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 pt-2">
                  <div className="p-4 rounded-xl bg-black border border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-neutral-400">Broadcast Reception</p>
                      <p className="text-sm font-bold text-white">
                        {remainingCooldownDays > 0
                          ? "In Cooldown (Paused)"
                          : donorProfile.is_available
                          ? "Active & Available"
                          : "Temporarily Paused"}
                      </p>
                    </div>
                    <Badge
                      variant={
                        remainingCooldownDays > 0
                          ? "default"
                          : donorProfile.is_available
                          ? "success"
                          : "warning"
                      }
                    >
                      {remainingCooldownDays > 0
                        ? "In Cooldown"
                        : donorProfile.is_available
                        ? "Available"
                        : "Unavailable"}
                    </Badge>
                  </div>

                  {remainingCooldownDays > 0 ? (
                    <p className="text-xs text-neutral-400">Return here after cooldown to resume new alerts.</p>
                  ) : (
                    <>
                      <Button type="button" variant="outline" disabled={savingAvailability} onClick={changeAvailability}>
                        {savingAvailability ? "Saving…" : donorProfile.is_available ? "Pause new alerts" : "Resume new alerts"}
                      </Button>
                      <p className="text-xs text-neutral-400">Changing availability keeps existing commitments in place.</p>
                    </>
                  )}
                  {availabilityError && <p role="alert">Could not verify availability. Refresh to check your status.</p>}
                  {!donorProfile.is_demo && <DirectorySharing />}
                  <div className="text-xs text-neutral-400 space-y-1.5 leading-relaxed">
                    <p className="flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-brand-400 shrink-0 mt-0.5" />
                      <span>
                        <strong className="text-neutral-200">Coverage Area:</strong>{" "}
                        {donorProfile.address_text}
                      </span>
                    </p>
                    <p className="flex items-start gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-neutral-400 shrink-0 mt-0.5" />
                      <span>
                        Accepted requests share contact details with that requester separately. Your GPS coordinates stay private.
                      </span>
                    </p>
                  </div>
                </CardContent>
              </Card>

              {/* Quick Stats Card */}
              <Card className="sm:col-span-2 lg:col-span-1">
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Heart className="w-4 h-4 text-brand-500" />
                    Donation Summary
                  </CardTitle>
                  <CardDescription>
                    Live summary of your confirmed donations and nearby alerts.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 pt-2">
                  <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3 text-center">
                    <div className="p-3 rounded-xl bg-brand-500/15 border border-brand-500/30">
                      <p className="text-2xl font-black text-brand-400">{completedCount}</p>
                      <p className="text-[11px] font-semibold text-neutral-300">
                        Donations Completed
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-blue-500/15 border border-blue-500/30">
                      <p className="text-2xl font-black text-blue-400">{activeAlerts.length}</p>
                      <p className="text-[11px] font-semibold text-neutral-300">
                        Active Nearby Alerts
                      </p>
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-black border border-neutral-800 text-xs text-neutral-300 space-y-1">
                    <p className="font-semibold text-white">
                      {activeAlerts.length > 0
                        ? `${activeAlerts.length} matching emergency ${
                            activeAlerts.length === 1 ? "alert requires" : "alerts require"
                          } attention`
                        : "Monitoring Active on Visible Tab"}
                    </p>
                    <p className="text-[11px] text-neutral-400">
                      Alerts update automatically every 15 seconds while this dashboard tab is open.
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Incoming Emergency Request Alerts Section */}
            <Card>
              <CardHeader>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <Radio
                        className={`w-4 h-4 text-brand-500 ${
                          activeAlerts.length > 0
                            ? "animate-pulse motion-reduce:animate-none"
                            : ""
                        }`}
                      />
                      <span>Incoming Emergency Request Alerts</span>
                    </CardTitle>
                    <CardDescription>
                      Compatible nearby emergency broadcasts matching your {donorProfile.blood_group} donor profile
                      {mounted
                        ? ` · Synced ${new Date(lastSyncedAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                          })}`
                        : ""}
                      .
                    </CardDescription>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void triggerNow()}
                    disabled={isRefreshing}
                    className="gap-1.5 text-xs self-start sm:self-auto"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
                    <span>{isRefreshing ? "Checking..." : "Refresh Alerts"}</span>
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                <div role="status" aria-live="polite" className="text-sm font-medium text-neutral-200 empty:hidden">{responseNotice}</div>
                <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs text-blue-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>Preliminary Compatibility Notice:</strong> Alert visibility reflects automated geographic proximity and preliminary blood compatibility only. Hospital laboratory crossmatching and clinical screening remain mandatory before donation.
                  </span>
                </div>

                {alertsError ? (
                  <div
                    role="alert"
                    className="py-8 text-center space-y-3 rounded-xl bg-red-500/10 border border-red-500/30 px-4"
                  >
                    <AlertCircle className="w-6 h-6 text-red-400 mx-auto" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-white">
                        Unable to check nearby emergency alerts
                      </p>
                      <p className="text-xs text-neutral-300 max-w-md mx-auto">{alertsError}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void triggerNow()}
                      className="gap-1.5 text-xs"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Check
                    </Button>
                  </div>
                ) : activeAlerts.length === 0 ? (
                  <div className="py-10 text-center space-y-2.5 rounded-xl bg-black border border-neutral-800/80 px-4">
                    <div className="w-11 h-11 rounded-full bg-neutral-900 border border-neutral-800 text-neutral-400 flex items-center justify-center mx-auto">
                      <Clock className="w-5 h-5" />
                    </div>
                    <p className="text-sm font-semibold text-white">
                      No active emergency alerts near you right now
                    </p>
                    <p className="text-xs text-neutral-400 max-w-md mx-auto leading-relaxed">
                      {remainingCooldownDays > 0
                        ? `Emergency broadcasts are paused during your ${remainingCooldownDays}-day medical cooldown.`
                        : !donorProfile.is_available
                        ? "Your availability is currently paused, so new broadcasts are not routed to your account."
                        : "When an open request compatible with your blood group expands within range, it will appear here automatically without reloading."}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {activeAlerts.map((alert) => (
                      <div
                        key={alert.response_id + alert.response_status}
                        className="p-5 rounded-xl bg-black border border-red-500/30 space-y-4"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge variant="blood" size="md">
                              <Droplets className="w-3.5 h-3.5 mr-1 inline" />
                              {alert.blood_group} Needed
                            </Badge>
                            <span className="text-sm font-bold text-white">
                              {alert.units_needed} {alert.units_needed === 1 ? "Unit" : "Units"}
                            </span>
                            {getUrgencyBadge(alert.deadline, nowMs)}
                            <Badge variant="outline" size="sm">
                              Status: {alert.response_status}
                            </Badge>
                          </div>

                          <CountdownTimer
                            deadline={alert.deadline}
                            onExpire={handleAlertExpire}
                            size="sm"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div className="space-y-1">
                            <p className="text-sm font-bold text-white flex items-start gap-2">
                              <MapPin className="w-4 h-4 text-brand-400 shrink-0 mt-0.5" />
                              <span>{alert.hospital_name}</span>
                            </p>
                            <p className="text-neutral-400 pl-6">{alert.address_text}</p>
                            <p className="text-neutral-400 pl-6">
                              Preliminary blood compatibility matched with your{" "}
                              <strong className="text-neutral-200">{donorProfile.blood_group}</strong>{" "}
                              group.
                            </p>
                          </div>

                          <div className="space-y-1.5 bg-[#0d0d10] p-3 rounded-lg border border-neutral-800">
                            <div className="flex items-center justify-between">
                              <span className="text-neutral-400">Approx. Distance:</span>
                              <strong className="text-emerald-400">
                                ~{alert.distance_km.toFixed(1)} km away
                              </strong>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-neutral-400">Broadcast Stage:</span>
                              <span className="text-neutral-200">
                                Stage {alert.current_stage} ({alert.current_radius_km} km radius)
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-neutral-400">Response Lock:</span>
                              <span className="text-neutral-400">{alert.response_status === "accepted" ? "Committed" : "Awaiting response"}</span>
                            </div>
                          </div>
                        </div>

                        <ResponseControls reported={!!progress?.some(row => row.request_id === alert.request_id && row.reported_at)} alert={alert} pending={responding || isRefreshing}
                          busy={activeAlerts.some((item) => item.response_status === "accepted")}
                          onSubmit={handleResponse} />
                        <div className="pt-2 border-t border-neutral-900 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                          <span className="flex items-center gap-1.5">
                            <Lock className="w-3 h-3 text-neutral-500" />
                            Patient identity and phone number stay private.
                          </span>
                          <span className="font-mono">Alert: {alert.response_id.slice(0, 8)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}

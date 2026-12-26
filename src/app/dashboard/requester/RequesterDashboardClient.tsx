"use client";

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
import { CountdownTimer } from "@/components/ui/CountdownTimer";
import { Modal } from "@/components/ui/Modal";
import { SearchStageProgress } from "@/components/radar/SearchStageProgress";
import { useVisiblePolling } from "@/lib/hooks/useVisiblePolling";
import { UserRole } from "@/types/database.types";
import { RequesterRequestSummary } from "@/lib/services/requesterRequests";
import { cancelBloodRequestAction, getRequesterRequestsAction } from "./actions";
import {
  ShieldAlert,
  PlusCircle,
  Search,
  Clock,
  RefreshCw,
  MapPin,
  Users,
  Calendar,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  Ban,
  Phone,
  FileText,
} from "lucide-react";

type StatusFilter = "all" | "active" | "completed" | "cancelled" | "expired";

export interface RequesterDashboardClientProps {
  initialInbox: Notice[] | null;
  initialProgress: Donation[] | null;
  initialNowMs: number;
  user: {
    email: string;
    role: UserRole;
    fullName: string;
  };
  initialRequests: RequesterRequestSummary[];
  initialError: string | null;
  newlyCreatedId?: string | null;
}

function getEffectiveLifecycle(req: RequesterRequestSummary, nowMs: number) {
  const deadlineMs = new Date(req.deadline).getTime();
  const isPastDeadline = Number.isFinite(deadlineMs) && deadlineMs <= nowMs;
  const isActiveOpen = req.status === "open" && !isPastDeadline;
  const isDeadlineReached = req.status === "open" && isPastDeadline;
  const active = isActiveOpen || (req.status === "locked" && !isPastDeadline);
  const isExpired = req.status === "expired" || isDeadlineReached || (req.status === "locked" && isPastDeadline);

  return {
    isPastDeadline,
    active,
    isActiveOpen,
    isDeadlineReached,
    isExpired,
  };
}

function formatTimestamp(isoString: string, mounted: boolean): string {
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return isoString;
  if (!mounted) {
    return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function RequesterDashboardClient({
  initialInbox,
  initialProgress,
  initialNowMs,
  user,
  initialRequests,
  initialError,
  newlyCreatedId,
}: RequesterDashboardClientProps) {
  const [requests, setRequests] = useState<RequesterRequestSummary[]>(initialRequests);
  const [loadError, setLoadError] = useState<string | null>(initialError);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [mounted, setMounted] = useState(false);
  // The first client render must match the server even across a second or deadline.
  const [progress, setProgress] = useState(initialProgress);
  const [nowMs, setNowMs] = useState(initialNowMs);

  const [showCreatedBanner, setShowCreatedBanner] = useState(Boolean(newlyCreatedId));
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [cancelTarget, setCancelTarget] = useState<RequesterRequestSummary | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setMounted(true);
      setNowMs(Date.now());
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const hasOpenRequests = requests.some((r) => r.status === "open" || r.status === "locked");

  // Keep reactive wall-clock sync for accurate active/expansion/expired indicators
  useEffect(() => {
    if (!hasOpenRequests) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasOpenRequests]);

  const pollRequesterRequests = useCallback(async (): Promise<boolean> => {
    try {
      const result = await getRequesterRequestsAction();
      if (result.error) {
        setLoadError(result.error);
        return false;
      }
      setRequests(result.requests);
      setProgress(await donationProgress());
      setLoadError(null);
      setNowMs(Date.now());
      return true;
    } catch {
      setLoadError("Network error while refreshing your emergency requests. Retrying automatically.");
      return false;
    }
  }, []);

  const { isPolling: isRefreshing, lastSyncedAt, triggerNow } = useVisiblePolling({
    intervalMs: 15000,
    maxBackoffMs: 120000,
    enabled: hasOpenRequests || Boolean(loadError),
    onPoll: pollRequesterRequests,
  });

  const handleRefreshRequests = useCallback(async () => {
    await triggerNow();
  }, [triggerNow]);

  const handleDeadlineExpire = useCallback(() => {
    setNowMs(Date.now());
    void triggerNow();
  }, [triggerNow]);

  // A dialog can outlive the request's deadline or another tab's cancellation.
  const currentTarget = cancelTarget && requests.find((item) => item.id === cancelTarget.id);
  const canCancel = Boolean(currentTarget && getEffectiveLifecycle(currentTarget, nowMs).active);

  const handleConfirmCancel = async () => {
    if (!cancelTarget || isCancelling) return;
    if (!currentTarget || !getEffectiveLifecycle(currentTarget, Date.now()).active) {
      setCancelTarget(null);
      setNowMs(Date.now());
      return;
    }
    setIsCancelling(true);
    setModalError(null);
    setActionError(null);
    setActionSuccess(null);

    try {
      const result = await cancelBloodRequestAction(cancelTarget.id);
      if (!result.success || !result.data) {
        setModalError(result.error || "Unable to cancel this request.");
        return;
      }

      const nextStatus = result.data.status;
      setRequests((prev) =>
        prev.map((item) =>
          item.id === cancelTarget.id ? { ...item, status: nextStatus } : item
        )
      );
      setActionSuccess(
        nextStatus === "expired"
          ? `The deadline for the ${cancelTarget.blood_group} request at ${cancelTarget.hospital_name} had already passed, so it has been closed as expired.`
          : `Emergency request (${cancelTarget.blood_group} at ${cancelTarget.hospital_name}) has been cancelled and active donor alerts were closed.`
      );
      setCancelTarget(null);
      await handleRefreshRequests();
    } catch {
      setModalError("Network error while cancelling request. Please retry.");
    } finally {
      setIsCancelling(false);
    }
  };

  // Authoritative summary counts
  const activeCount = requests.filter((r) => getEffectiveLifecycle(r, nowMs).active).length;
  const completedCount = requests.filter((r) => r.status === "completed").length;
  const cancelledCount = requests.filter((r) => r.status === "cancelled").length;
  const expiredCount = requests.filter((r) => getEffectiveLifecycle(r, nowMs).isExpired).length;

  const filteredRequests = requests.filter((req) => {
    const lifecycle = getEffectiveLifecycle(req, nowMs);
    if (filter === "active") return lifecycle.active;
    if (filter === "completed") return req.status === "completed";
    if (filter === "cancelled") return req.status === "cancelled";
    if (filter === "expired") return lifecycle.isExpired;
    return true;
  });

  const hasPendingAutoExpiry = requests.some((r) => getEffectiveLifecycle(r, nowMs).isDeadlineReached);

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar user={user} />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8 [overflow-wrap:anywhere]">
        <Inbox initial={initialInbox} />
        <DonationPanel rows={progress} donor={false} />
        {/* Welcome Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0d0d10] p-6 rounded-2xl border border-neutral-800 shadow-lg">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xl sm:text-2xl font-extrabold text-white">
                Welcome, {user.fullName}
              </span>
              <Badge variant="info" size="md">
                Requester Portal
              </Badge>
            </div>
            <p className="text-xs sm:text-sm text-neutral-400">
              Broadcast verified emergency blood requests with automated 3 km to 10 km cascading donor matching and monitor live lifecycles.
            </p>
            <Link href="/dashboard/profile" className="inline-flex items-center py-2 text-sm font-semibold text-brand-400 hover:underline">
              My Profile →
            </Link>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <Link href="/emergency-request">
              <Button variant="danger" size="sm" className="gap-1.5 text-xs font-bold shadow-md">
                <ShieldAlert className="w-3.5 h-3.5" />
                Post Emergency Request
              </Button>
            </Link>
            <Link href="/find-donors">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                <Search className="w-3.5 h-3.5" />
                Find Donors
              </Button>
            </Link>
          </div>
        </div>

        {/* Newly Created Confirmation Banner */}
        {showCreatedBanner && (
          <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Your emergency blood request has been broadcast and stored. Active matching results and countdown details are shown below.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowCreatedBanner(false)}
              className="text-emerald-300 hover:text-white text-xs font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Action Feedback Banners */}
        {actionSuccess && (
          <div
            role="status"
            className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{actionSuccess}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionSuccess(null)}
              className="text-emerald-300 hover:text-white text-xs font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-200 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-red-300 hover:text-white text-xs font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Status Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-4 text-center">
              <p className="text-xs font-semibold text-neutral-400">Active Requests</p>
              <p className="text-2xl font-extrabold text-brand-400 mt-1">{activeCount}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <p className="text-xs font-semibold text-neutral-400">Completed Requests</p>
              <p className="text-2xl font-extrabold text-emerald-400 mt-1">{completedCount}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <p className="text-xs font-semibold text-neutral-400">Cancelled Requests</p>
              <p className="text-2xl font-extrabold text-neutral-300 mt-1">{cancelledCount}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <p className="text-xs font-semibold text-neutral-400">Expired Requests</p>
              <p className="text-2xl font-extrabold text-amber-400 mt-1">{expiredCount}</p>
            </CardContent>
          </Card>
        </div>

        {/* Medical Safety Disclaimer */}
        <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs text-blue-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <span>
            <strong>Medical Safety Notice:</strong> Donor counts reflect preliminary blood-group and proximity matching only. Final medical eligibility, screening, and blood crossmatching must always be confirmed by qualified medical professionals at the hospital.
          </span>
        </div>

        {/* Pending Auto-Expiration Notice when an open request reaches deadline */}
        {hasPendingAutoExpiry && (
          <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              One or more requests have reached their emergency deadline and are no longer shown as active. They remain marked &ldquo;Deadline Reached&rdquo; while awaiting the next background expiration sweep.
            </span>
          </div>
        )}

        {/* Emergency Requests List */}
        <Card>
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-lg">Your Emergency Requests</CardTitle>
                <CardDescription>
                  Server-authoritative request status, 3 km → 5 km → 10 km cascading matching, and live sync
                  {mounted && hasOpenRequests
                    ? ` · Last synced ${new Date(lastSyncedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}`
                    : ""}
                  .
                </CardDescription>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleRefreshRequests()}
                  disabled={isRefreshing}
                  className="gap-1.5 text-xs"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
                  <span>{isRefreshing ? "Refreshing..." : "Refresh"}</span>
                </Button>
                <Link href="/emergency-request">
                  <Button variant="ghost" size="sm" className="gap-1 text-xs text-brand-400 hover:text-brand-300">
                    <PlusCircle className="w-3.5 h-3.5" />
                    New Request
                  </Button>
                </Link>
              </div>
            </div>

            {/* Filter Bar */}
            {requests.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-3">
                {(
                  [
                    { key: "all", label: `All (${requests.length})` },
                    { key: "active", label: `Active (${activeCount})` },
                    { key: "completed", label: `Completed (${completedCount})` },
                    { key: "cancelled", label: `Cancelled (${cancelledCount})` },
                    { key: "expired", label: `Expired (${expiredCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(tab.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      filter === tab.key
                        ? "bg-brand-600/20 text-brand-300 border-brand-500/40"
                        : "bg-black text-neutral-400 border-neutral-800 hover:text-white hover:border-neutral-700"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </CardHeader>

          <CardContent>
            {loadError ? (
              <div className="py-10 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-red-500/15 border border-red-500/30 text-red-400 flex items-center justify-center mx-auto">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">Failed to load emergency requests</p>
                  <p className="text-xs text-neutral-400 max-w-md mx-auto">{loadError}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleRefreshRequests()}
                  className="gap-1.5 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry Loading
                </Button>
              </div>
            ) : requests.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-neutral-900 border border-neutral-800 text-neutral-400 flex items-center justify-center mx-auto">
                  <Clock className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">No emergency requests yet</p>
                  <p className="text-xs text-neutral-400 max-w-sm mx-auto">
                    When you or a patient needs urgent blood units, submit a request to notify eligible nearby donors within 3 km.
                  </p>
                </div>
                <Link href="/emergency-request">
                  <Button variant="danger" size="sm" className="gap-1.5 mt-2 text-xs font-semibold">
                    <PlusCircle className="w-3.5 h-3.5" />
                    Create Emergency Request
                  </Button>
                </Link>
              </div>
            ) : filteredRequests.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <p className="text-sm font-semibold text-white">
                  No requests match the &ldquo;{filter}&rdquo; filter
                </p>
                <p className="text-xs text-neutral-400">
                  Switch filter tabs above to view your other emergency requests.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredRequests.map((req) => {
                  const lifecycle = getEffectiveLifecycle(req, nowMs);
                  const isNewlyCreated = newlyCreatedId === req.id;

                  let statusBadge = <Badge variant="outline">Unknown</Badge>;
                  if (lifecycle.isActiveOpen) {
                    statusBadge = (
                      <Badge variant="danger" dot pulse>
                        Open · Stage {req.current_stage} ({req.current_radius_km} km)
                      </Badge>
                    );
                  } else if (lifecycle.isDeadlineReached) {
                    statusBadge = (
                      <Badge variant="warning">
                        Deadline Reached (Expired State)
                      </Badge>
                    );
                  } else if (lifecycle.isExpired) {
                    statusBadge = <Badge variant="warning">Expired</Badge>;
                  } else if (req.status === "cancelled") {
                    statusBadge = <Badge variant="outline">Cancelled</Badge>;
                  } else if (req.status === "completed") {
                    statusBadge = <Badge variant="success">Completed</Badge>;
                  } else if (req.status === "locked") {
                    statusBadge = <Badge variant="info">All places filled</Badge>;
                  }

                  return (
                    <div
                      key={req.id}
                      className={`p-5 rounded-xl bg-black border transition-colors space-y-4 ${
                        isNewlyCreated
                          ? "border-emerald-500/50 ring-1 ring-emerald-500/20"
                          : lifecycle.isActiveOpen
                          ? "border-red-500/30"
                          : "border-neutral-800"
                      }`}
                    >
                      {/* Top Row: Blood Group, Units, Status & Countdown */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <Badge variant="blood" size="md">
                            {req.blood_group}
                          </Badge>
                          <span className="text-sm font-bold text-white">
                            {req.units_needed} {req.units_needed === 1 ? "Unit" : "Units"} Needed
                          </span>
                          <Badge variant="outline" size="sm">
                            {req.single_donor ? "Single donor" : "Multi-Donor Allowed"}
                          </Badge>
                          {statusBadge}
                        </div>

                        <div className="flex items-center gap-2">
                          {req.status === "open" ? (
                            <CountdownTimer
                              deadline={req.deadline}
                              onExpire={handleDeadlineExpire}
                              size="sm"
                            />
                          ) : req.status === "cancelled" ? (
                            <span className="inline-flex items-center gap-1 text-xs text-neutral-400">
                              <Ban className="w-3.5 h-3.5" />
                              Closed by Requester
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Hospital & Patient Summary */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                        <div className="space-y-1.5">
                          <p className="text-sm font-bold text-white flex items-start gap-2">
                            <MapPin className="w-4 h-4 text-brand-400 shrink-0 mt-0.5" />
                            <span>{req.hospital_name}</span>
                          </p>
                          <p className="text-neutral-400 pl-6">{req.address_text}</p>
                          <p className="text-neutral-300 pl-6">
                            Patient: <strong className="text-white">{req.patient_name}</strong>
                          </p>
                          <p className="text-neutral-400 pl-6 flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-neutral-500" />
                            <span>{req.contact_number}</span>
                          </p>
                        </div>

                        <div className="space-y-1.5 bg-[#0d0d10] p-3.5 rounded-lg border border-neutral-800/80">
                          <div className="flex items-center justify-between text-neutral-300">
                            <span className="flex items-center gap-1.5 text-neutral-400">
                              <Users className="w-3.5 h-3.5 text-emerald-400" />
                              Matched Donors Notified:
                            </span>
                            <strong
                              className={
                                req.matched_donors_count > 0 ? "text-emerald-400" : "text-neutral-400"
                              }
                            >
                              {req.matched_donors_count}
                            </strong>
                          </div>
                          {req.matched_donors_count === 0 && (
                            <p className="text-[11px] text-neutral-500">
                              No eligible registered donors matched within {req.current_radius_km} km.
                            </p>
                          )}
                          <div className="flex items-center justify-between text-neutral-300">
                            <span className="text-neutral-400">Matching Radius:</span>
                            <span>
                              Stage {req.current_stage} · {req.current_radius_km} km
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-neutral-300">
                            <span className="flex items-center gap-1.5 text-neutral-400">
                              <Calendar className="w-3.5 h-3.5" />
                              Created:
                            </span>
                            <span>{formatTimestamp(req.created_at, mounted)}</span>
                          </div>
                          <div className="flex items-center justify-between text-neutral-300">
                            <span className="flex items-center gap-1.5 text-neutral-400">
                              <Clock className="w-3.5 h-3.5" />
                              Deadline:
                            </span>
                            <span>{formatTimestamp(req.deadline, mounted)}</span>
                          </div>
                        </div>
                      </div>

                      {lifecycle.active && (
                        <section className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-2">
                          {loadError || req.contactError ? (
                            <p className="text-xs text-amber-300">Refresh to verify donor commitments.</p>
                          ) : (
                            <>
                              <h4 className="text-sm font-bold text-emerald-200">
                                Confirmed volunteers · {req.accepted.length} / {req.single_donor ? 1 : req.units_needed}
                              </h4>
                              {req.accepted.map((person, i) => (
                                <div key={i} className="flex flex-wrap gap-2 justify-between text-sm">
                                  <span className="break-words min-w-0">{person.full_name} · {person.blood_group}</span>
                                  <a className="underline text-emerald-300" href={"tel:" + person.phone}>{person.phone}</a>
                                </div>
                              ))}
                              {req.accepted.length > 0 && (
                                <p className="text-xs text-neutral-400">Call to coordinate. Acceptance does not confirm a donation.</p>
                              )}
                            </>
                          )}
                        </section>
                      )}
                      <SearchStageProgress
                        currentStage={req.current_stage}
                        currentRadiusKm={req.current_radius_km}
                        isActiveOpen={lifecycle.isActiveOpen}
                        isExpiredOrDeadlineReached={lifecycle.isExpired}
                        isCancelled={req.status === "cancelled"}
                        status={req.status}
                        nextEscalationAt={req.next_escalation_at}
                        lastExpandedAt={req.last_expanded_at}
                        nowMs={nowMs}
                        mounted={mounted}
                      />

                      {req.notes && (
                        <div className="p-3 rounded-lg bg-neutral-950 border border-neutral-800/80 text-xs text-neutral-300 flex items-start gap-2">
                          <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0 mt-0.5" />
                          <span>
                            <strong className="text-neutral-200">Medical Notes:</strong> {req.notes}
                          </span>
                        </div>
                      )}

                      {/* Footer Actions */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-neutral-900 text-[11px] text-neutral-500">
                        <span className="font-mono">ID: {req.id}</span>

                        {lifecycle.active && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setModalError(null);
                              setCancelTarget(req);
                            }}
                            className="gap-1.5 text-xs border-red-500/30 text-red-400 hover:bg-red-500/10 hover:text-red-300"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Cancel Request</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      {/* Cancellation Confirmation Modal */}
      <Modal
        isOpen={canCancel || isCancelling}
        onClose={() => {
          if (!isCancelling) {
            setCancelTarget(null);
            setModalError(null);
          }
        }}
        title="Cancel Emergency Blood Request?"
        description="This action stops donor notifications and closes the request."
        size="sm"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isCancelling}
              onClick={() => {
                setCancelTarget(null);
                setModalError(null);
              }}
            >
              Keep Request Open
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={isCancelling}
              onClick={handleConfirmCancel}
              className="gap-1.5"
            >
              {isCancelling ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Cancelling...</span>
                </>
              ) : (
                <>
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Confirm Cancellation</span>
                </>
              )}
            </Button>
          </>
        }
      >
        {cancelTarget && (
          <div className="space-y-3 text-xs text-neutral-300 [overflow-wrap:anywhere]">
            {modalError && (
              <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}
            <p>
              Are you sure you want to cancel your emergency request for{" "}
              <strong className="text-white">
                {cancelTarget.blood_group} ({cancelTarget.units_needed}{" "}
                {cancelTarget.units_needed === 1 ? "unit" : "units"})
              </strong>{" "}
              at <strong className="text-white">{cancelTarget.hospital_name}</strong>?
            </p>
            <p className="text-neutral-400">
              Active alerts for matched donors will be retired immediately and cannot be reopened under the same request ID.
            </p>
          </div>
        )}
      </Modal>

      <Footer />
    </div>
  );
}

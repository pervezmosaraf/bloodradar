"use client";

import React from "react";
import { Check, Radio, Clock, AlertTriangle } from "lucide-react";

export interface SearchStageProgressProps {
  currentStage: number;
  currentRadiusKm: number;
  isActiveOpen: boolean;
  isExpiredOrDeadlineReached: boolean;
  isCancelled: boolean;
  status: string;
  nextEscalationAt: string | null;
  lastExpandedAt: string | null;
  nowMs: number;
  mounted: boolean;
}

const STAGES = [
  { stage: 1, radiusKm: 3, title: "Stage 1 — Searching within 3 km" },
  { stage: 2, radiusKm: 5, title: "Stage 2 — Expanding search to 5 km" },
  { stage: 3, radiusKm: 10, title: "Stage 3 — Expanding search to 10 km" },
] as const;

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function SearchStageProgress({
  currentStage,
  isActiveOpen,
  isExpiredOrDeadlineReached,
  isCancelled,
  status,
  nextEscalationAt,
  lastExpandedAt,
  nowMs,
  mounted,
}: SearchStageProgressProps) {
  const nextEscMs = nextEscalationAt ? new Date(nextEscalationAt).getTime() : NaN;
  const hasValidNextEsc = Number.isFinite(nextEscMs);
  const msUntilNextEsc = hasValidNextEsc ? nextEscMs - nowMs : 0;
  const isPendingExpansion = isActiveOpen && currentStage < 3 && hasValidNextEsc && msUntilNextEsc <= 0;
  const nextTargetRadius = currentStage === 1 ? 5 : 10;

  return (
    <div
      className="p-3.5 rounded-xl bg-[#0d0d10] border border-neutral-800/80 space-y-3"
      aria-label={`Cascading donor search progression: currently at Stage ${currentStage}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-neutral-200">
          <Radio
            className={`w-3.5 h-3.5 shrink-0 ${
              isActiveOpen ? "text-brand-400 animate-pulse motion-reduce:animate-none" : "text-neutral-500"
            }`}
          />
          <span>Cascading Search Progression</span>
        </div>

        {/* Next Expansion Countdown / Pending Transition / Closed Status */}
        {isActiveOpen ? (
          currentStage >= 3 ? (
            <span className="text-[11px] font-medium text-emerald-400">
              Maximum 10 km radius active
            </span>
          ) : isPendingExpansion ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-[11px] font-semibold text-amber-300">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              Pending expansion to {nextTargetRadius} km (awaiting scheduler sweep)
            </span>
          ) : hasValidNextEsc ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-neutral-900 border border-neutral-800 text-[11px] font-mono text-neutral-200">
              <Clock className="w-3 h-3 text-brand-400 shrink-0" />
              Next expansion ({nextTargetRadius} km) in {formatMmSs(msUntilNextEsc)}
            </span>
          ) : (
            <span className="text-[11px] text-neutral-400">
              Stage {currentStage} active · Monitoring nearby donors
            </span>
          )
        ) : isCancelled ? (
          <span className="text-[11px] text-neutral-400">
            Search stopped at Stage {currentStage} (cancelled)
          </span>
        ) : isExpiredOrDeadlineReached ? (
          <span className="text-[11px] text-amber-400">
            Search stopped at Stage {currentStage} (deadline reached)
          </span>
        ) : status === "completed" ? (
          <span className="text-[11px] text-emerald-400">
            Completed at Stage {currentStage}
          </span>
        ) : (
          <span className="text-[11px] text-blue-300">
            Paused at Stage {currentStage} ({status})
          </span>
        )}
      </div>

      {/* 3-Step Visual Progression */}
      <ol className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {STAGES.map((step) => {
          const isCompleted = currentStage > step.stage;
          const isCurrent = currentStage === step.stage;

          let containerClasses =
            "border-neutral-800/80 bg-black/70 text-neutral-500";
          let badgeClasses =
            "bg-neutral-900 border-neutral-700 text-neutral-400";

          if (isCompleted) {
            containerClasses =
              "border-emerald-500/25 bg-emerald-500/5 text-emerald-200";
            badgeClasses =
              "bg-emerald-500/20 border-emerald-500/40 text-emerald-300";
          } else if (isCurrent && isActiveOpen) {
            containerClasses =
              "border-brand-500/40 bg-brand-500/10 text-white";
            badgeClasses =
              "bg-brand-500/20 border-brand-500/50 text-brand-300";
          } else if (isCurrent) {
            containerClasses =
              "border-neutral-700 bg-neutral-900/70 text-neutral-200";
            badgeClasses =
              "bg-neutral-800 border-neutral-600 text-neutral-300";
          }

          return (
            <li
              key={step.stage}
              aria-current={isCurrent ? "step" : undefined}
              className={`flex items-center gap-2.5 p-2.5 rounded-lg border transition-colors ${containerClasses}`}
            >
              <span
                className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 text-[11px] font-bold ${badgeClasses}`}
              >
                {isCompleted ? (
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                ) : isCurrent && isActiveOpen ? (
                  <span
                    className="w-2 h-2 rounded-full bg-brand-400 animate-ping motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  step.stage
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight">{step.title}</span>
            </li>
          );
        })}
      </ol>

      {lastExpandedAt && (
        <p className="text-[11px] text-neutral-500">
          Last radius expansion recorded at{" "}
          {mounted
            ? new Date(lastExpandedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })
            : `${new Date(lastExpandedAt).toISOString().slice(11, 16)} UTC`}
        </p>
      )}
    </div>
  );
}

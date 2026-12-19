"use client";

import React, { useEffect, useState } from "react";
import { cn } from "@/lib/utils/cn";
import { CheckCircle2, ShieldAlert } from "lucide-react";

export interface CooldownRingProps {
  cooldownEndsAt: string | null;
  initialNowMs?: number;
  size?: number;
  strokeWidth?: number;
  className?: string;
}

export function CooldownRing({
  cooldownEndsAt,
  initialNowMs,
  size = 140,
  strokeWidth = 10,
  className,
}: CooldownRingProps) {
  const [now, setNow] = useState(initialNowMs);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!cooldownEndsAt) return;
    const target = Date.parse(cooldownEndsAt);
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const current = Date.now();
      setMounted(true);
      setNow(current);
      if (current < target) timer = setTimeout(update, Math.min(60000, target - current));
    };
    timer = setTimeout(update, 0);
    return () => clearTimeout(timer);
  }, [cooldownEndsAt]);

  if (!cooldownEndsAt) {
    return (
      <div className={cn("flex flex-col items-center justify-center p-4 text-center", className)}>
        <div className="w-16 h-16 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center justify-center mb-2">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <span className="text-sm font-bold text-emerald-400">Ready to Donate</span>
        <span className="text-xs text-neutral-400 mt-0.5">No active cooldown</span>
      </div>
    );
  }

  if (now === undefined) return <span>Checking cooldown…</span>;
  const targetDate = new Date(cooldownEndsAt).getTime();
  const diffMs = targetDate - now;

  const isComplete = diffMs <= 0;

  if (isComplete) {
    return (
      <div className={cn("flex flex-col items-center justify-center p-4 text-center", className)}>
        <div className="w-16 h-16 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center justify-center mb-2">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <span className="text-sm font-bold text-emerald-400">Cooldown Complete</span>
        <span className="text-xs text-neutral-400 mt-0.5">Eligible to donate blood</span>
      </div>
    );
  }

  const remainingDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  const totalCooldownDays = 90;
  const daysCompleted = Math.max(0, Math.min(totalCooldownDays, totalCooldownDays - remainingDays));
  const percentage = (daysCompleted / totalCooldownDays) * 100;

  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percentage / 100) * circumference;

  const formattedDate = mounted
    ? new Date(cooldownEndsAt).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "90 days";

  return (
    <div className={cn("flex flex-col items-center justify-center", className)}>
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="rotate-[-90deg]">
          {/* Background Track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            className="text-neutral-800"
            fill="transparent"
          />
          {/* Progress Arc */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            className="text-amber-500 transition-all duration-500"
            fill="transparent"
          />
        </svg>

        {/* Center Label */}
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-3xl font-extrabold text-white tracking-tight leading-none">
            {remainingDays}
          </span>
          <span className="text-[10px] uppercase font-bold text-neutral-400 mt-1">Days Left</span>
        </div>
      </div>

      <div className="mt-3 text-center">
        <div className="inline-flex items-center gap-1 text-xs font-semibold text-amber-400 bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 rounded-full">
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Active 90-Day Cooldown</span>
        </div>
        <p className="text-[11px] text-neutral-400 mt-1">Eligible on {formattedDate}</p>
      </div>
    </div>
  );
}

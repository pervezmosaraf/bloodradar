import React, { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { ArrowUpRight, ArrowDownRight } from "lucide-react";

export interface StatCardProps {
  title: string;
  value: string | number;
  description?: string;
  icon?: ReactNode;
  trend?: {
    value: number;
    isPositive: boolean;
    label?: string;
  };
  accentColor?: "brand" | "navy" | "emerald" | "amber";
  className?: string;
}

export function StatCard({
  title,
  value,
  description,
  icon,
  trend,
  accentColor = "brand",
  className,
}: StatCardProps) {
  const accentClasses = {
    brand: "bg-brand-500/15 text-brand-400 border-brand-500/30",
    navy: "bg-neutral-800/80 text-neutral-200 border-neutral-700",
    emerald: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    amber: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  };

  return (
    <div
      className={cn(
        "relative bg-[#0d0d10] rounded-xl border border-neutral-800/90 p-5 shadow-lg shadow-black/40 overflow-hidden flex flex-col justify-between hover:border-neutral-700 transition-all",
        className
      )}
    >
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-neutral-400">{title}</p>
          <p className="text-2xl lg:text-3xl font-extrabold text-white mt-1 tracking-tight">
            {value}
          </p>
        </div>
        {icon && (
          <div
            className={cn(
              "w-10 h-10 rounded-xl flex items-center justify-center border shrink-0",
              accentClasses[accentColor]
            )}
          >
            {icon}
          </div>
        )}
      </div>

      {(description || trend) && (
        <div className="mt-4 flex items-center gap-2 text-xs">
          {trend && (
            <span
              className={cn(
                "inline-flex items-center font-semibold",
                trend.isPositive ? "text-emerald-400" : "text-red-400"
              )}
            >
              {trend.isPositive ? (
                <ArrowUpRight className="w-3.5 h-3.5 mr-0.5" />
              ) : (
                <ArrowDownRight className="w-3.5 h-3.5 mr-0.5" />
              )}
              {trend.value}%
            </span>
          )}
          {description && <span className="text-neutral-400">{description}</span>}
        </div>
      )}
    </div>
  );
}

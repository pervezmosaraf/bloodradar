"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Search, Heart, Sparkles } from "lucide-react";
import { BLOOD_GROUPS, BloodGroup } from "@/lib/constants/bloodGroups";

export function BloodGroupSearch() {
  const router = useRouter();
  const [selectedGroup, setSelectedGroup] = useState<string>("O+");

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedGroup) {
      router.push(`/find-donors?group=${encodeURIComponent(selectedGroup)}`);
    } else {
      router.push("/find-donors");
    }
  };

  const quickGroups: { group: BloodGroup; note: string }[] = [
    { group: "O-", note: "Universal Donor" },
    { group: "O+", note: "Highest Demand" },
    { group: "B+", note: "Common" },
    { group: "A+", note: "Common" },
    { group: "AB-", note: "Rare" },
  ];

  return (
    <Card className="border-neutral-800/90 shadow-lg overflow-hidden bg-[#0d0d10]">
      <CardContent className="p-6 sm:p-8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          {/* Header */}
          <div className="space-y-1.5 max-w-md">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-brand-400">
              <Heart className="w-3.5 h-3.5 fill-brand-500 text-brand-500" />
              <span>Immediate Compatibility Match</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Find Donors by Blood Group
            </h2>
            <p className="text-xs sm:text-sm text-neutral-400 leading-relaxed">
              Select the patient&apos;s blood type to search for active, verified donors currently available near you.
            </p>
          </div>

          {/* Form */}
          <form onSubmit={handleSearch} className="flex-1 max-w-md w-full flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
            <div className="flex-1">
              <Select
                label="Required Blood Group"
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
              >
                {BLOOD_GROUPS.map((group) => (
                  <option key={group} value={group}>
                    {group} Blood Group
                  </option>
                ))}
              </Select>
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              className="gap-2 font-bold whitespace-nowrap h-10"
            >
              <Search className="w-4 h-4" />
              Search Donors
            </Button>
          </form>
        </div>

        {/* Quick Click Badges */}
        <div className="mt-5 pt-4 border-t border-neutral-800 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-neutral-400 flex items-center gap-1 mr-1">
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            Quick Select:
          </span>
          {quickGroups.map((item) => (
            <button
              key={item.group}
              type="button"
              onClick={() => setSelectedGroup(item.group)}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all border ${
                selectedGroup === item.group
                  ? "bg-brand-600 text-white border-brand-500 shadow-sm"
                  : "bg-black text-neutral-300 border-neutral-800 hover:border-brand-500/50 hover:bg-brand-500/10"
              }`}
            >
              <span className="font-bold">{item.group}</span>
              <span className={`text-[10px] ${selectedGroup === item.group ? "text-brand-100" : "text-neutral-500"}`}>
                ({item.note})
              </span>
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

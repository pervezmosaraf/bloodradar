"use client";

import React from "react";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { UserRole } from "@/types/database.types";
import { Users, Database, Activity } from "lucide-react";

export interface AdminDashboardClientProps {
  user: {
    email: string;
    role: UserRole;
    fullName: string;
  };
  totalUsers: number;
}

export function AdminDashboardClient({ user, totalUsers }: AdminDashboardClientProps) {
  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar user={user} />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0d0d10] border border-neutral-800 text-white p-6 rounded-2xl shadow-lg">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-xl sm:text-2xl font-extrabold tracking-tight">
                System Administration
              </span>
              <Badge variant="danger" size="md">
                Admin Console
              </Badge>
            </div>
            <p className="text-xs sm:text-sm text-neutral-400">
              Live operational metrics, audit logging, and automated pg_cron scheduler inspection.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-400" />
                Network Users
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-black text-white">{totalUsers}</p>
              <p className="text-xs text-neutral-400 mt-1">Verified profiles in database</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Activity className="w-4 h-4 text-brand-500" />
                Scheduler Engine
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm font-bold text-emerald-400 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
                pg_cron active
              </p>
              <p className="text-xs text-neutral-400 mt-1">Running expand_request_radius()</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Database className="w-4 h-4 text-indigo-400" />
                PostGIS Engine
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm font-bold text-indigo-400">ST_DWithin GIST</p>
              <p className="text-xs text-neutral-400 mt-1">Spatial spherical geometry enabled</p>
            </CardContent>
          </Card>
        </div>
      </main>

      <Footer />
    </div>
  );
}

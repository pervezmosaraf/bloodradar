import React from "react";
import Link from "next/link";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { getAuthenticatedProfile, getDashboardPathForRole } from "@/lib/auth/server";
import { EmergencyRequestForm } from "./EmergencyRequestForm";
import { ShieldAlert, LogIn, UserPlus, ArrowRight, Search } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function EmergencyRequestPage() {
  const auth = await getAuthenticatedProfile();

  const navbarUser = auth
    ? {
        email: auth.email,
        role: auth.profile.role,
        fullName: auth.profile.full_name || "User",
      }
    : undefined;

  const isAuthorizedRequester = Boolean(auth && auth.profile.role === "requester");

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar user={navbarUser} />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        <div className="space-y-2 text-center">
          <Badge variant="danger" dot pulse>
            High Urgency Protocol
          </Badge>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Broadcast Emergency Blood Request
          </h1>
          <p className="text-neutral-400 text-sm max-w-xl mx-auto">
            We alert eligible donors within 3 km of the hospital. If your request stays open, the search can expand to 5 km and then 10 km, subject to the current coverage limit and deadline.
          </p>
        </div>

        {isAuthorizedRequester ? (
          <EmergencyRequestForm />
        ) : auth ? (
          <Card className="border-amber-500/30 shadow-2xl">
            <CardHeader className="bg-amber-500/10 border-b border-amber-500/20">
              <div className="flex items-center gap-2 text-amber-400">
                <ShieldAlert className="w-5 h-5" />
                <CardTitle className="text-base text-white">
                  Requester Account Required
                </CardTitle>
              </div>
              <CardDescription>
                Signed in as {auth.email} ({auth.profile.role} role).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-6">
              <p className="text-sm text-neutral-300 leading-relaxed">
                Only active <strong>requester</strong> accounts are permitted to broadcast emergency blood requests. Your current account cannot submit patient requests under BloodRadar&apos;s role separation rules.
              </p>
              <div className="flex flex-wrap gap-3">
                <Link href={getDashboardPathForRole(auth.profile.role)}>
                  <Button variant="primary" size="md" className="gap-2">
                    <span>Return to My Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                </Link>
                <Link href="/find-donors">
                  <Button variant="outline" size="md" className="gap-2">
                    <Search className="w-4 h-4" />
                    <span>Browse Nearby Donors</span>
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card className="border-red-500/30 shadow-2xl">
            <CardHeader className="bg-red-500/10 border-b border-red-500/20">
              <div className="flex items-center gap-2 text-brand-400">
                <ShieldAlert className="w-5 h-5" />
                <CardTitle className="text-base text-white">
                  Sign In Required to Broadcast Emergency Request
                </CardTitle>
              </div>
              <CardDescription>
                Authentication protects patients and prevents unauthorized emergency dispatches.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5 pt-6">
              <p className="text-sm text-neutral-300 leading-relaxed">
                Sign in with an active <strong>requester account</strong> to enter the request details and select the hospital on the Dhaka map.
              </p>

              <div className="p-3.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-neutral-400">
                <strong className="text-neutral-200">Medical Safety Note:</strong> BloodRadar performs preliminary blood-group and proximity matching only. Final medical eligibility and blood crossmatching must be confirmed by qualified medical professionals at the hospital.
              </div>

              <div className="flex flex-wrap gap-3">
                <Link href="/login">
                  <Button variant="danger" size="md" className="gap-2 font-bold">
                    <LogIn className="w-4 h-4" />
                    <span>Sign In as Requester</span>
                  </Button>
                </Link>
                <Link href="/register">
                  <Button variant="outline" size="md" className="gap-2">
                    <UserPlus className="w-4 h-4" />
                    <span>Create Requester Account</span>
                  </Button>
                </Link>
                <Link href="/find-donors">
                  <Button variant="ghost" size="md" className="gap-2">
                    <Search className="w-4 h-4" />
                    <span>Find Donors</span>
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>
        )}
      </main>

      <Footer />
    </div>
  );
}

"use client";
import { preferences } from "@/lib/sitePreferences";

import React, { useState, useEffect, Suspense } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { BLOOD_GROUPS, BloodGroup } from "@/lib/constants/bloodGroups";
import {
  Search,
  Phone,
  MapPin,
  Shield,
  Heart,
  Loader2,
  Users,
  AlertCircle,
} from "lucide-react";

// Dynamically import LocationPickerMap client-side
const LocationPickerMap = dynamic(() => import("@/components/map/LocationPickerMap"), {
  ssr: false,
  loading: () => (
    <div className="h-48 sm:h-56 w-full rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-xs text-neutral-400 animate-pulse">
      Loading interactive map...
    </div>
  ),
});

interface DonorSearchResult {
  id: string;
  label: string;
  contact_name: string | null;
  contact_phone: string | null;
  blood_group: string;
  is_available: boolean;
  distance_km: number;
  is_demo: boolean;
}

function DonorProfile({ donor }: { donor: DonorSearchResult }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const name = donor.contact_name || donor.label;
  const phone = donor.contact_name && donor.contact_phone && /^01[3-9]\d{8}$/.test(donor.contact_phone)
    ? donor.contact_phone : null;

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`View profile for ${name}`}
        onClick={() => dialog.current?.showModal()}
        className="cursor-pointer text-xs font-semibold text-brand-400 after:absolute after:inset-0 after:rounded-xl hover:text-brand-300 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand-400"
      >
        View profile →
      </button>
      <dialog
        ref={dialog}
        aria-label="Donor profile"
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-neutral-700 bg-[#101014] p-6 text-white shadow-xl backdrop:bg-black/75"
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          if (event.clientX < box.left || event.clientX > box.right ||
              event.clientY < box.top || event.clientY > box.bottom) dialog.current?.close();
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Donor profile</h2>
          <button type="button" className="rounded-lg px-3 py-2 text-sm hover:bg-neutral-800" onClick={() => dialog.current?.close()}>Close</button>
        </div>
        <h3 className="my-5 text-2xl font-bold [overflow-wrap:anywhere]">{name}</h3>
        <dl className="grid grid-cols-2 gap-y-4 border-y border-neutral-800 py-5 text-sm">
          <dt>Blood group</dt><dd className="text-right font-bold text-brand-400">{donor.blood_group}</dd>
          <dt>Distance</dt><dd className="text-right">~{donor.distance_km} km away</dd>
          <dt>Availability</dt><dd className="text-right">{donor.is_available ? "Available" : "Unavailable"}</dd>
          <dt>Mobile</dt><dd className="text-right">{phone || "Private"}</dd>
        </dl>
        {donor.is_demo && <p className="mt-4">Demo profile</p>}
        {phone ? (
          <a className="mt-5 flex items-center justify-center gap-2 rounded-xl bg-emerald-700 p-3 font-semibold" href={`tel:${phone}`}>
            <Phone size={18} /> Call donor
          </a>
        ) : (
          <p className="mt-5 text-sm leading-relaxed text-neutral-400">
            Only signed-in members can see contact details shared by a donor.
          </p>
        )}
      </dialog>
    </>
  );
}

function FindDonorsContent() {
  const searchParams = useSearchParams();
  const supabase = createClient();

  const initialGroup = (searchParams?.get("group") as BloodGroup) || "All";

  const [selectedGroup, setSelectedGroup] = useState<string>(initialGroup);
  const [selectedRadius, setSelectedRadius] = useState<number>(5); // 3, 5, or 10 km
  const [searchCoords, setSearchCoords] = useState<{ lat: number; lng: number }>({
    lat: 23.8103, // Default Central Dhaka
    lng: 90.4125,
  });

  const [signedIn, setSignedIn] = useState(false);
  const [results, setResults] = useState<DonorSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLocationChange = (lat: number, lng: number) => {
    setSearchCoords({ lat, lng });
  };

  const searchVersion = React.useRef(0);
  useEffect(() => {
    let current: string | null | undefined;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const next = session?.user.id ?? null;
      if (event === "SIGNED_OUT" || (current !== undefined && current !== next)) {
        searchVersion.current++;
        setResults([]);
        setHasSearched(false);
        setLoading(false);
      }
      setSignedIn(Boolean(next));
      current = next;
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  const handleSearch = async (radius=selectedRadius) => {
    const version = ++searchVersion.current;
    setResults([]);
    setLoading(true);
    setError(null);
    setHasSearched(true);

    try {
      // Call PostgreSQL function search_donors via Supabase RPC
      const { data, error: rpcError } = await supabase.rpc("search_donors", {
        p_lat: searchCoords.lat,
        p_lng: searchCoords.lng,
        p_radius_km: radius,
        p_blood_group: selectedGroup === "All" ? null : selectedGroup,
      });

      if (version !== searchVersion.current) return;
      if (rpcError) {
        setError(
          rpcError.code === "PT429"
            ? "Search limit reached. Please wait one minute before searching again."
            : "Donor search is currently unavailable. Please try again shortly."
        );
        setResults([]);
      } else {
        setResults((data as DonorSearchResult[]) || []);
      }
    } catch {
      if (version !== searchVersion.current) return;
      setError( "Search failed. Please verify your connection.");
      setResults([]);
    } finally {
      if (version === searchVersion.current) setLoading(false);
    }
  };

  // Perform initial search on load
  useEffect(() => {
    let live=true;
    const version=searchVersion.current;
    void preferences().then(config=>{
      if(!live || searchVersion.current!==version)return;
      const radius=[3,5,10].includes(Number(config.radius))?Number(config.radius):5;
      setSelectedRadius(radius);
      void handleSearch(radius);
    });
    return () => {live=false};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        {/* Header */}
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-500/15 border border-brand-500/30 text-brand-400 text-xs font-semibold">
            <Heart className="w-3.5 h-3.5 fill-brand-500 text-brand-500" />
            <span>Donor Search Directory</span>
          </div>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Find Compatible Blood Donors
          </h1>
          <p className="text-neutral-400 text-sm max-w-2xl">
            Locate eligible, active donors by blood group and proximity across Dhaka using PostGIS radius calculation.
          </p>
        </div>

        {/* Filter Controls Card */}
        <Card className="shadow-xl border-neutral-800">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-bold text-white">
              Proximity Search Filters
            </CardTitle>
            <CardDescription className="text-xs">
              Select your patient&apos;s hospital location and radius to query eligible donors.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select
                label="Required Blood Group"
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
              >
                <option value="All">All Blood Groups</option>
                {BLOOD_GROUPS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </Select>

              <Select
                label="Search Radius"
                value={selectedRadius.toString()}
                onChange={(e) => setSelectedRadius(parseInt(e.target.value, 10))}
              >
                <option value="3">3 km (Immediate Hospital Vicinity)</option>
                <option value="5">5 km (City Zone Radius)</option>
                <option value="10">10 km (Metropolitan Radius)</option>
              </Select>
            </div>

            {/* Map Location Picker */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-neutral-300 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-brand-500" />
                <span>Search Center Point (Click Map or Use GPS)</span>
              </p>
              <LocationPickerMap
                initialLat={searchCoords.lat}
                initialLng={searchCoords.lng}
                onChange={handleLocationChange}
              />
            </div>

            <Button
              variant="primary"
              onClick={()=>handleSearch()}
              disabled={loading}
              className="gap-2 font-bold w-full sm:w-auto shadow-md"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Searching Proximity Network...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Search Donors within {selectedRadius} km
                </>
              )}
            </Button>
          </CardContent>
        </Card>

        {/* Privacy Notice Banner */}
        <div className="p-4 rounded-xl bg-blue-500/15 border border-blue-500/30 text-xs text-blue-200 flex items-start gap-3 shadow-sm">
          <Shield className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Anyone can search. Sign in to open donor profiles. Names and phone numbers appear only with donor consent.
          </p>
        </div>

        {/* Results Section */}
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-neutral-800 pb-2">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Users className="w-5 h-5 text-brand-500" />
              <span>Available Donors</span>
              <Badge variant="default" size="sm">
                {results.length} Found
              </Badge>
            </h2>
            <span className="text-xs text-neutral-400 font-medium">
              Radius: {selectedRadius} km | Blood Group: {selectedGroup}
            </span>
          </div>

          {error && (
            <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-300 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Query Status</p>
                <p className="leading-relaxed">{error}</p>
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-16 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-brand-500 animate-spin mx-auto" />
              <p className="text-xs font-semibold text-neutral-400">
                Executing PostGIS spatial proximity query...
              </p>
            </div>
          ) : results.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {results.map((donor) => (
                <Card key={donor.id} className="relative isolate hover:border-brand-500/60 transition-all shadow-lg">
                  <CardContent className="p-5 space-y-3">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-10 h-10 rounded-full bg-brand-500/15 text-brand-400 flex items-center justify-center font-bold text-sm border border-brand-500/30">
                          {donor.blood_group}
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-sm text-white [overflow-wrap:anywhere]">{donor.label}</p>
                          <p className="text-xs text-neutral-400">{signedIn ? "Registered donor" : "Sign in for details"}</p>
                        </div>
                      </div>
                      <Badge variant="danger" size="sm">
                        {donor.blood_group}
                      </Badge>
                    </div>

                    <div className="pt-2 border-t border-neutral-800 flex items-center justify-between text-xs">
                      <span className="text-neutral-300 flex items-center gap-1 font-medium">
                        <MapPin className="w-3.5 h-3.5 text-neutral-500" />
                        ~{donor.distance_km} km away
                      </span>

                      <div className="flex items-center gap-1.5">
                        {donor.is_demo && (
                          <Badge variant="default" size="sm" className="text-[10px]">
                            Demo
                          </Badge>
                        )}
                        <Badge variant="success" size="sm" className="text-[10px]">
                          Available
                        </Badge>
                      </div>
                    </div>
                    {signedIn ? (
                      <DonorProfile donor={donor} />
                    ) : (
                      <Link
                        href="/login"
                        className="text-xs font-semibold text-brand-400 after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand-400"
                      >
                        Sign in to view profile →
                      </Link>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            hasSearched && (
              <div className="py-16 text-center space-y-3 bg-[#0d0d10] rounded-2xl border border-neutral-800">
                <div className="w-12 h-12 rounded-full bg-neutral-900 text-neutral-400 flex items-center justify-center mx-auto">
                  <Heart className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    No matching donors found within {selectedRadius} km
                  </p>
                  <p className="text-xs text-neutral-400 max-w-sm mx-auto">
                    Try expanding the search radius to 10 km, or select &quot;All Blood Groups&quot; to see nearby volunteer donors.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelectedRadius(10)}
                  className="text-xs gap-1 mt-2"
                >
                  Expand Radius to 10 km
                </Button>
              </div>
            )
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}

export default function FindDonorsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex flex-col bg-black text-neutral-100">
          <Navbar />
          <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-16 flex items-center justify-center">
            <div className="text-center space-y-2">
              <div className="w-8 h-8 border-4 border-brand-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
              <p className="text-xs text-neutral-400 font-medium">Loading search directory...</p>
            </div>
          </main>
          <Footer />
        </div>
      }
    >
      <FindDonorsContent />
    </Suspense>
  );
}

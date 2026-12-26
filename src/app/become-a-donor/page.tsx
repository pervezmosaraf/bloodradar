"use client";
import { paused } from "@/lib/sitePreferences";

import React, { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { createClient, isSupabaseClientConfigured } from "@/lib/supabase/client";
import { AccountUnavailable } from "@/components/ui/AccountUnavailable";
import { donorProfileServerSchema, donorRegistrationSchema } from "@/lib/validators/auth";
import { saveDonorProfile } from "./actions";
import { BLOOD_GROUPS, BloodGroup } from "@/lib/constants/bloodGroups";
import {
  Heart,
  User,
  Mail,
  Lock,
  Phone,
  Calendar,
  MapPin,
  AlertCircle,
  CheckCircle2,
  Loader2,
  ArrowRight,
} from "lucide-react";

// Client-only dynamic Leaflet map import
const LocationPickerMap = dynamic(() => import("@/components/map/LocationPickerMap"), {
  ssr: false,
  loading: () => (
    <div className="h-64 sm:h-72 w-full rounded-xl bg-neutral-900 border border-neutral-800 flex flex-col items-center justify-center gap-2 text-xs text-neutral-400 animate-pulse">
      <MapPin className="w-6 h-6 text-neutral-500 animate-bounce" />
      <span>Loading interactive Dhaka map...</span>
    </div>
  ),
});

export default function BecomeADonorPage() {
  const router = useRouter();
  const supabase = createClient();

  const [formData, setFormData] = useState({
    fullName: "",
    bloodGroup: "O+" as BloodGroup,
    phone: "",
    email: "",
    password: "",
    dateOfBirth: "",
    weightConfirmed: false,
    lastDonationDate: "",
    latitude: 0,
    longitude: 0,
    addressText: "",
    isAvailable: true,
    shareDirectoryContact: false,
    disclaimerAccepted: false,
  });

  const coverageSection = useRef<HTMLDivElement>(null);
  const hasSelectedLocation = formData.latitude !== 0 && formData.longitude !== 0;
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMissingSupabase = !isSupabaseClientConfigured();

  const [account, setAccount] = useState<{ id: string; email: string } | null>(null);
  const identity = useRef<string | null>(null);
  useEffect(() => {
    if (isMissingSupabase) return;
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user;
      const id = user?.id ?? null;
      if (identity.current !== id) {
        identity.current = id;
        let checked = false;
        try {
          checked = !!id && Number(localStorage.getItem("directory-draft:" + id)) > Date.now();
        } catch { /* Storage is optional. */ }
        setFormData(prev => ({ ...prev, shareDirectoryContact: checked }));
      }
      setAccount(user ? { id: user.id, email: user.email ?? "" } : null);
    });
    return () => data.subscription.unsubscribe();
  }, [isMissingSupabase, supabase]);

  const handleChange = (field: string, value: any) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    setFormError(null);
  };

  const handleLocationChange = (lat: number, lng: number) => {
    setFormData((prev) => ({ ...prev, latitude: lat, longitude: lng }));
    if (fieldErrors.latitude || fieldErrors.longitude) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.latitude;
        delete next.longitude;
        return next;
      });
    }
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMessage(null);
    setFieldErrors({});

    if (isMissingSupabase) return;

    // 1. Check location selection first
    if (!hasSelectedLocation) {
      coverageSection.current?.scrollIntoView({ block: "center" });
      setFieldErrors((prev) => ({
        ...prev,
        latitude: "Please select your location on the map by clicking or using GPS.",
      }));
      setFormError("A coverage location on the map is required so nearby emergencies can find you.");
      return;
    }

    // 2. Zod Validation
    const validation = (account ? donorProfileServerSchema : donorRegistrationSchema).safeParse({
      ...formData,
      lastDonationDate: formData.lastDonationDate ? formData.lastDonationDate : null,
    });

    if (!validation.success) {
      const errors: Record<string, string> = {};
      validation.error.issues.forEach((err) => {
        const field = err.path[0] as string;
        if (!errors[field]) {
          errors[field] = err.message;
        }
      });
      setFieldErrors(errors);
      setFormError("Please correct the errors in the registration form.");
      return;
    }

    setIsSubmitting(true);

    try {
      // 3. Check if user is already signed in (logged-in donor profile completion flow)
      const { data: sessionData } = await supabase.auth.getSession();
      let userId = sessionData?.session?.user?.id;
      let hasActiveSession = Boolean(sessionData?.session);

      if (userId !== account?.id) {
        setFormError("Your sign-in changed. Please reload the page before continuing.");
        setIsSubmitting(false);
        return;
      }
      if (!userId) {
        if(await paused()){
          setFormError("New registrations are paused. Please try later.");
          setIsSubmitting(false);
          return;
        }
        // Sign up new user
        const { data: authData, error: authError } = await supabase.auth.signUp({
          email: formData.email.trim(),
          password: formData.password,
          options: {
            emailRedirectTo: new URL("/login", window.location.origin).href,
            data: {
              full_name: formData.fullName.trim(),
              phone: formData.phone.trim(),
              role: "donor",
            },
          },
        });

        if (authError) {
          if (
            authError.message.toLowerCase().includes("already registered") ||
            authError.message.toLowerCase().includes("unique constraint") ||
            authError.status === 422
          ) {
            setFormError(
              "This email is already registered. Sign in to your existing account or contact support for help."
            );
          } else if (authError.message.toLowerCase().includes("fetch failed") || authError.message.toLowerCase().includes("failed to fetch")) {
            setFormError("We couldn’t connect. Check your internet connection and try again.");
          } else {
            setFormError("Sign up failed. Please check your credentials.");
          }
          setIsSubmitting(false);
          return;
        }

        userId = authData.user?.id;
        hasActiveSession = Boolean(authData.session);
      }

      if (!userId || !hasActiveSession) {
        // Restore only the visible checkbox for this account, never grant access here.
        if (userId && formData.shareDirectoryContact) {
          try {
            localStorage.setItem("directory-draft:" + userId, String(Date.now() + 3600000));
          } catch { /* The final form can still be completed manually. */ }
        }
        // Confirmation required before session is returned
        setSuccessMessage(
          "Verify your email, sign in and open Become a Donor. Re-enter your details, select your location and confirm the required contact sharing agreement before submitting."
        );
        setIsSubmitting(false);
        return;
      }

      // 4. Server-side validation, role check, and donor record persistence
      const saveResult = await saveDonorProfile({
        fullName: formData.fullName,
        bloodGroup: formData.bloodGroup,
        phone: formData.phone,
        dateOfBirth: formData.dateOfBirth,
        weightConfirmed: formData.weightConfirmed,
        lastDonationDate: formData.lastDonationDate ? formData.lastDonationDate : null,
        latitude: formData.latitude,
        longitude: formData.longitude,
        addressText: formData.addressText,
        isAvailable: formData.isAvailable,
        shareDirectoryContact: formData.shareDirectoryContact,
        disclaimerAccepted: formData.disclaimerAccepted,
      });

      if (!saveResult.success) {
        if (saveResult.fieldErrors) {
          setFieldErrors(saveResult.fieldErrors);
        }
        setFormError(
          saveResult.error ||
            "Account registered, but saving donor details encountered an issue. Please sign in to finalize your profile."
        );
        setIsSubmitting(false);
        return;
      }

      try { localStorage.removeItem("directory-draft:" + userId); } catch { /* Optional draft */ }
      if (saveResult.sharingUnconfirmed) {
        setSuccessMessage("Your donor profile was saved. We could not confirm contact sharing. Check the setting in your donor dashboard.");
        setIsSubmitting(false);
        return;
      }
      router.push("/dashboard/donor");
      router.refresh();
    } catch {
      setFormError("An unexpected error occurred. Please verify your connection.");
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar />

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-10">
        <Card className="shadow-2xl border-neutral-800">
          <CardHeader className="text-center">
            <div className="w-12 h-12 rounded-full bg-brand-500/15 text-brand-400 border border-brand-500/30 flex items-center justify-center mx-auto mb-2 shadow-inner">
              <Heart className="w-6 h-6 fill-brand-500 text-brand-500" />
            </div>
            <CardTitle className="text-2xl font-bold text-white">{account ? "Complete your donor profile" : "Register as a Blood Donor"}</CardTitle>
            <CardDescription className="max-w-md mx-auto text-xs sm:text-sm">
              Set your coverage area on the map to receive emergency alerts when someone near you needs blood.
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-2">
            {isMissingSupabase ? (
              <AccountUnavailable action="Donor registration" />
            ) : successMessage ? (
              <div className="space-y-4 py-4">
                <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold text-emerald-300">Registration Received!</p>
                    <p className="text-emerald-200/90 leading-relaxed">{successMessage}</p>
                  </div>
                </div>
                <Link href="/login">
                  <Button variant="primary" fullWidth className="gap-2">
                    Proceed to Sign In
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                </Link>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-6" noValidate>
                {/* Form Error Banner */}
                {formError && (
                  <div className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-300 flex items-start gap-2.5 animate-shake">
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <div className="flex-1 font-medium">{formError}</div>
                  </div>
                )}

                {/* Section 1: Personal & Blood Group */}
                <div className="space-y-4">
                  <h3 className="font-bold uppercase tracking-wider text-xs border-b border-neutral-800 pb-1.5 text-neutral-400">
                    1. Donor Identity
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Input
                      label="Full Name"
                      placeholder="e.g. Shakil Hossain"
                      value={formData.fullName}
                      onChange={(e) => handleChange("fullName", e.target.value)}
                      error={fieldErrors.fullName}
                      required
                      leftIcon={<User className="w-4 h-4 text-neutral-500" />}
                    />

                    <Select
                      label="Blood Group"
                      value={formData.bloodGroup}
                      onChange={(e) => handleChange("bloodGroup", e.target.value)}
                      error={fieldErrors.bloodGroup}
                      required
                    >
                      {BLOOD_GROUPS.map((bg) => (
                        <option key={bg} value={bg}>
                          {bg}
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Input
                      label="Phone Number"
                      placeholder="01712345678"
                      value={formData.phone}
                      onChange={(e) => handleChange("phone", e.target.value)}
                      error={fieldErrors.phone}
                      helperText="11-digit Bangladeshi mobile number"
                      required
                      leftIcon={<Phone className="w-4 h-4 text-neutral-500" />}
                    />

                    <Input
                      label="Email Address"
                      type="email"
                      placeholder="shakil@example.com"
                      value={account?.email ?? formData.email}
                      readOnly={Boolean(account)}
                      onChange={(e) => handleChange("email", e.target.value)}
                      error={fieldErrors.email}
                      required
                      leftIcon={<Mail className="w-4 h-4 text-neutral-500" />}
                    />
                  </div>

                  {!account && <Input
                    label="Password"
                    type="password"
                    placeholder="Minimum 8 characters"
                    value={formData.password}
                    onChange={(e) => handleChange("password", e.target.value)}
                    error={fieldErrors.password}
                    helperText="At least 8 characters"
                    required
                    leftIcon={<Lock className="w-4 h-4 text-neutral-500" />}
                  />}
                </div>

                {/* Section 2: Medical & Eligibility */}
                <div className="space-y-4">
                  <h3 className="font-bold uppercase tracking-wider text-xs border-b border-neutral-800 pb-1.5 text-neutral-400">
                    2. Medical Eligibility & Cooldown Check
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Input
                      label="Date of Birth"
                      type="date"
                      value={formData.dateOfBirth}
                      onChange={(e) => handleChange("dateOfBirth", e.target.value)}
                      error={fieldErrors.dateOfBirth}
                      helperText="Must be 18 years or older"
                      required
                      leftIcon={<Calendar className="w-4 h-4 text-neutral-500" />}
                    />

                    <Input
                      label="Last Donation Date (Optional)"
                      type="date"
                      value={formData.lastDonationDate}
                      onChange={(e) => handleChange("lastDonationDate", e.target.value)}
                      error={fieldErrors.lastDonationDate}
                      helperText="Leave blank if never donated before"
                      leftIcon={<Heart className="w-4 h-4 text-neutral-500" />}
                    />
                  </div>

                  <div className="space-y-3 pt-1">
                    {/* Weight Checkbox */}
                    <label className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${fieldErrors.weightConfirmed ? "border-red-500/50 bg-red-500/10" : "border-neutral-800 bg-black/60 hover:bg-neutral-900"}`}>
                      <input
                        type="checkbox"
                        checked={formData.weightConfirmed}
                        onChange={(e) => handleChange("weightConfirmed", e.target.checked)}
                        className="mt-0.5 rounded bg-black border-neutral-700 text-brand-600 focus:ring-brand-500 w-4 h-4"
                      />
                      <span className="text-neutral-300 leading-relaxed">
                        <strong className="text-white">Weight Confirmation:</strong> I confirm that I weigh at least 50 kg (110 lbs), meeting safe donation criteria.
                      </span>
                    </label>
                    {fieldErrors.weightConfirmed && (
                      <p className="text-xs text-red-400 font-medium pl-1">{fieldErrors.weightConfirmed}</p>
                    )}

                    {/* Medical Disclaimer Checkbox */}
                    <label className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${fieldErrors.disclaimerAccepted ? "border-red-500/50 bg-red-500/10" : "border-neutral-800 bg-black/60 hover:bg-neutral-900"}`}>
                      <input
                        type="checkbox"
                        checked={formData.disclaimerAccepted}
                        onChange={(e) => handleChange("disclaimerAccepted", e.target.checked)}
                        className="mt-0.5 rounded bg-black border-neutral-700 text-brand-600 focus:ring-brand-500 w-4 h-4"
                      />
                      <span className="text-neutral-300 leading-relaxed">
                        <strong className="text-white">Medical Health Declaration:</strong> I declare that I am feeling in good health, do not carry transmissible blood infections, and acknowledge that final donation eligibility is subject to on-site hospital screening.
                      </span>
                    </label>
                    {fieldErrors.disclaimerAccepted && (
                      <p className="text-xs text-red-400 font-medium pl-1">{fieldErrors.disclaimerAccepted}</p>
                    )}
                  </div>
                </div>

                {/* Section 3: Interactive Map Location Picker */}
                <div ref={coverageSection} className="space-y-4">
                  <h3 className="font-bold uppercase tracking-wider text-xs border-b border-neutral-800 pb-1.5 text-neutral-400">
                    3. Proximity Location (Required)
                  </h3>

                  <LocationPickerMap
                    initialLat={hasSelectedLocation ? formData.latitude : undefined}
                    initialLng={hasSelectedLocation ? formData.longitude : undefined}
                    description="Tap the map to place your coverage pin, drag it to adjust, or use your current location."
                    onChange={handleLocationChange}
                    error={fieldErrors.latitude || fieldErrors.longitude}
                  />

                  <Input
                    label="Area / Landmark Note"
                    placeholder="e.g. Near Dhanmondi 27 or Uttara Sector 4"
                    value={formData.addressText}
                    onChange={(e) => handleChange("addressText", e.target.value)}
                    error={fieldErrors.addressText}
                    helperText="Required general neighborhood/landmark note (do not enter your exact home address)"
                    required
                    leftIcon={<MapPin className="w-4 h-4 text-neutral-500" />}
                  />
                </div>

                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-blue-500/30 bg-blue-500/15 p-4">
                  <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-500"
                    required aria-invalid={!!fieldErrors.shareDirectoryContact} aria-describedby={fieldErrors.shareDirectoryContact ? "sharing-error" : undefined} checked={formData.shareDirectoryContact} disabled={isSubmitting}
                    onChange={e => {
                      handleChange("shareDirectoryContact", e.target.checked);
                      if (account && !e.target.checked) {
                        try { localStorage.removeItem("directory-draft:" + account.id); } catch { /* Optional draft */ }
                      }
                    }} />
                  <span className="text-xs leading-relaxed text-blue-200">
                    <strong className="mb-1 block text-sm text-white">Share my name and mobile number in Find Donors (required)</strong>
                    When I’m available, anyone signed in can see my full name and mobile number and call me before I accept a request. I can turn sharing off in my donor dashboard. My exact location stays private.
                    {fieldErrors.shareDirectoryContact && (
                      <span id="sharing-error" role="alert" className="mt-2 block font-medium text-red-300">
                        {fieldErrors.shareDirectoryContact}
                      </span>
                    )}
                  </span>
                </label>

                <Button
                  type="submit"
                  variant="primary"
                  fullWidth
                  size="lg"
                  disabled={isSubmitting}
                  className="font-bold text-sm shadow-md"
                >
                  {isSubmitting ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Registering Donor Profile...
                    </span>
                  ) : (
                    "Complete Donor Registration"
                  )}
                </Button>

                <p className="text-center text-xs text-neutral-400 pt-1">
                  Already registered?{" "}
                  <Link href="/login" className="font-semibold text-brand-400 hover:underline">
                    Sign In
                  </Link>
                </p>
              </form>
            )}
          </CardContent>
        </Card>
      </main>

      <Footer />
    </div>
  );
}

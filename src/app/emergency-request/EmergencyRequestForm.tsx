"use client";

import React, { useState, useRef } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { BLOOD_GROUPS, BloodGroup } from "@/lib/constants/bloodGroups";
import { DHAKA_HOSPITALS } from "@/lib/constants/dhakaAreas";
import { bloodRequestSchema } from "@/lib/validators/request";
import {
  createEmergencyRequestAction,
  EmergencyRequestResultData,
} from "./actions";
import {
  ShieldAlert,
  AlertTriangle,
  Radio,
  MapPin,
  Clock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Building2,
  FileText,
  ArrowRight,
  RefreshCw,
} from "lucide-react";

const LocationPickerMap = dynamic(() => import("@/components/map/LocationPickerMap"), {
  ssr: false,
  loading: () => (
    <div className="h-64 sm:h-72 w-full rounded-xl bg-neutral-900 border border-neutral-800 flex flex-col items-center justify-center gap-2 text-xs text-neutral-400 animate-pulse">
      <MapPin className="w-6 h-6 text-neutral-500 animate-bounce" />
      <span>Loading interactive Dhaka map...</span>
    </div>
  ),
});

const DEADLINE_PRESETS = [
  { value: "0.25", label: "15 minutes (0.25 hours — Minimum)" },
  { value: "1", label: "1 hour" },
  { value: "2", label: "2 hours" },
  { value: "4", label: "4 hours (Recommended)" },
  { value: "8", label: "8 hours" },
  { value: "12", label: "12 hours" },
  { value: "24", label: "24 hours" },
  { value: "48", label: "48 hours" },
  { value: "72", label: "72 hours (Maximum)" },
  { value: "custom", label: "Custom duration (0.25 – 72 hours)" },
];

function generateClientUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function EmergencyRequestForm() {
  const router = useRouter();
  const submitLockRef = useRef(false);

  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [patientName, setPatientName] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [bloodGroup, setBloodGroup] = useState<BloodGroup>("O+");
  const [unitsNeeded, setUnitsNeeded] = useState<string>("1");

  const [hospitalChoice, setHospitalChoice] = useState<string>("");
  const [hospitalName, setHospitalName] = useState("");
  const [addressText, setAddressText] = useState("");
  const [latitude, setLatitude] = useState<number>(0);
  const [longitude, setLongitude] = useState<number>(0);

  const [deadlinePreset, setDeadlinePreset] = useState<string>("4");
  const [customDeadlineHours, setCustomDeadlineHours] = useState<string>("4");
  const [singleDonor, setSingleDonor] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>("");

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isConflictError, setIsConflictError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<EmergencyRequestResultData | null>(null);

  const effectiveDeadlineHours =
    deadlinePreset === "custom" ? Number(customDeadlineHours) : Number(deadlinePreset);

  const clearFieldError = (field: string) => {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleHospitalSelect = (value: string) => {
    setHospitalChoice(value);
    setFormError(null);
    clearFieldError("hospitalName");
    clearFieldError("addressText");
    clearFieldError("latitude");
    clearFieldError("longitude");

    if (!value) {
      return;
    }

    if (value === "__custom__") {
      setHospitalName("");
      setAddressText("");
      return;
    }

    const match = DHAKA_HOSPITALS.find((h) => h.name === value);
    if (match) {
      setHospitalName(match.name);
      setAddressText(match.address);
      setLatitude(match.lat);
      setLongitude(match.lng);
    }
  };

  const handleMapLocationChange = (lat: number, lng: number) => {
    setLatitude(lat);
    setLongitude(lng);
    clearFieldError("latitude");
    clearFieldError("longitude");
  };

  const handleStartFreshSubmission = () => {
    setIdempotencyKey(generateClientUuid());
    setSubmittedResult(null);
    setFormError(null);
    setIsConflictError(false);
    setFieldErrors({});
  };

  const handleResetAfterConflict = () => {
    setIdempotencyKey(generateClientUuid());
    setFormError(null);
    setIsConflictError(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (submitLockRef.current || isSubmitting) {
      return;
    }

    setFormError(null);
    setIsConflictError(false);
    setFieldErrors({});

    const activeKey = idempotencyKey || generateClientUuid();
    if (!idempotencyKey) {
      setIdempotencyKey(activeKey);
    }

    const payload = {
      patientName,
      contactNumber,
      bloodGroup,
      unitsNeeded: Number(unitsNeeded),
      hospitalName,
      addressText,
      latitude,
      longitude,
      deadlineHours: effectiveDeadlineHours,
      singleDonor,
      notes,
      idempotencyKey: activeKey,
    };

    // Client-side Zod validation
    const parsed = bloodRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      parsed.error.issues.forEach((err) => {
        const key = err.path[0] as string;
        if (!errors[key]) {
          errors[key] = err.message;
        }
      });

      if (latitude === 0 && longitude === 0) {
        errors.latitude = "Please select a hospital or click/drag a pin on the Dhaka map";
      }

      setFieldErrors(errors);
      setFormError("Please review the highlighted fields before broadcasting.");
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);

    try {
      const result = await createEmergencyRequestAction(parsed.data);

      if (!result.success || !result.data) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setIsConflictError(result.errorCode === "IDEMPOTENCY_CONFLICT");
        setFormError(result.error || "Unable to submit emergency request. Please retry.");
        return;
      }

      setSubmittedResult(result.data);
      router.refresh();
    } catch {
      // Keep the same idempotencyKey intact so the requester can safely retry
      setFormError(
        "A network error occurred while submitting your request. Your details and submission token were preserved—please retry safely."
      );
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (submittedResult) {
    const formattedDeadline = new Date(submittedResult.deadline).toLocaleString();

    return (
      <Card className="border-emerald-500/40 shadow-2xl">
        <CardHeader className="bg-emerald-500/10 border-b border-emerald-500/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-400">
              <CheckCircle2 className="w-5 h-5" />
              <CardTitle className="text-lg text-white">
                Emergency Request Broadcast Confirmed
              </CardTitle>
            </div>
            {submittedResult.isDuplicate && (
              <Badge variant="info" size="sm">
                Duplicate Submission Prevented (Idempotent Replay)
              </Badge>
            )}
          </div>
          <CardDescription>
              See the first matches within 3 km. Follow the search on your requester dashboard.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-black border border-neutral-800">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">Blood Group & Units</p>
              <p className="text-base font-bold text-white mt-1">
                {bloodGroup} · {unitsNeeded} {Number(unitsNeeded) === 1 ? "Unit" : "Units"}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-black border border-neutral-800">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">Matching Stage</p>
              <p className="text-base font-bold text-brand-400 mt-1">
                Stage {submittedResult.currentStage} ({submittedResult.currentRadiusKm} km)
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-black border border-neutral-800">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">Eligible Donors Notified</p>
              <p className="text-base font-bold text-emerald-400 mt-1">
                {submittedResult.matchedDonorsCount}{" "}
                {submittedResult.matchedDonorsCount === 1 ? "Donor" : "Donors"}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-black border border-neutral-800">
              <p className="text-[11px] uppercase tracking-wider text-neutral-400">Request Status</p>
              <p className="text-base font-bold text-white uppercase mt-1">{submittedResult.status}</p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-neutral-950 border border-neutral-800 space-y-1.5 text-xs text-neutral-300">
            <p>
              <strong className="text-white">Request ID:</strong>{" "}
              <span className="font-mono text-neutral-400">{submittedResult.requestId}</span>
            </p>
            <p>
              <strong className="text-white">Hospital:</strong> {hospitalName} ({addressText})
            </p>
            <p>
              <strong className="text-white">Server-Authoritative Deadline:</strong> {formattedDeadline}
            </p>
          </div>

          {submittedResult.matchedDonorsCount === 0 && (
            <div className="p-3.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                No eligible registered donors were found within <strong>3 km</strong> right now. You can monitor this request on your Requester Dashboard or browse registered donors nearby.
              </span>
            </div>
          )}

          <div className="p-3.5 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs text-blue-200">
            <strong>Medical Safety Notice:</strong> Donor matching reflects blood-group rules and proximity only. Final medical screening, hemoglobin eligibility, and laboratory crossmatching must be confirmed at {hospitalName} by qualified medical staff.
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <Button
              type="button"
              variant="danger"
              size="lg"
              className="flex-1 gap-2 font-bold"
              onClick={() => router.push(`/dashboard/requester?created=${submittedResult.requestId}`)}
            >
              <span>Go to Requester Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => {
                setPatientName("");
                setContactNumber("");
                setHospitalChoice("");
                setHospitalName("");
                setAddressText("");
                setLatitude(0);
                setLongitude(0);
                setNotes("");
                handleStartFreshSubmission();
              }}
            >
              Submit Another Request
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-red-500/30 shadow-2xl">
      <CardHeader className="bg-red-500/10 border-b border-red-500/20">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-brand-400">
            <ShieldAlert className="w-5 h-5" />
            <CardTitle className="text-base text-white">Patient & Clinical Details</CardTitle>
          </div>
          <Badge variant="outline" size="sm">
            Starts within 3 km
          </Badge>
        </div>
        <CardDescription>
          Check the blood group, hospital location and deadline before sending your request.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-6">
        <form onSubmit={handleSubmit} noValidate className="space-y-6">
          {formError && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-500/15 border border-red-500/40 text-xs text-red-200 space-y-2"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
              {isConflictError && (
                <div className="flex flex-wrap gap-2 pl-6">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={handleResetAfterConflict}
                  >
                    <RefreshCw className="w-3 h-3" />
                    Generate Fresh Submission Token
                  </Button>
                  <Link href="/dashboard/requester">
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs">
                      Check Requester Dashboard
                    </Button>
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* Patient & Contact */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              name="patientName"
              label="Patient Full Name *"
              placeholder="e.g. Farhana Yasmin"
              value={patientName}
              onChange={(e) => {
                setPatientName(e.target.value);
                clearFieldError("patientName");
              }}
              error={fieldErrors.patientName}
              maxLength={100}
              disabled={isSubmitting}
              required
            />
            <Input
              name="contactNumber"
              label="Emergency Contact Number *"
              placeholder="01712345678"
              helperText="11-digit Bangladeshi mobile number starting with 01"
              value={contactNumber}
              onChange={(e) => {
                setContactNumber(e.target.value);
                clearFieldError("contactNumber");
              }}
              error={fieldErrors.contactNumber}
              maxLength={11}
              disabled={isSubmitting}
              required
            />
          </div>

          {/* Blood Group & Units */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              name="bloodGroup"
              label="Blood Group Required *"
              value={bloodGroup}
              onChange={(e) => {
                setBloodGroup(e.target.value as BloodGroup);
                clearFieldError("bloodGroup");
              }}
              error={fieldErrors.bloodGroup}
              disabled={isSubmitting}
            >
              {BLOOD_GROUPS.map((bg) => (
                <option key={bg} value={bg}>
                  {bg}
                </option>
              ))}
            </Select>
            <Input
              name="unitsNeeded"
              label="Units Required *"
              type="number"
              min={1}
              max={10}
              step={1}
              value={unitsNeeded}
              onChange={(e) => {
                setUnitsNeeded(e.target.value);
                clearFieldError("unitsNeeded");
              }}
              helperText="Supported range: 1 to 10 whole units"
              error={fieldErrors.unitsNeeded}
              disabled={isSubmitting}
              required
            />
          </div>

          {/* Hospital Selection & Custom Option */}
          <div className="space-y-4 pt-2 border-t border-neutral-800/80">
            <Select
              name="hospitalPreset"
              label="Hospital / Clinical Center Selection *"
              leftIcon={<Building2 className="w-4 h-4" />}
              value={hospitalChoice}
              onChange={(e) => handleHospitalSelect(e.target.value)}
              disabled={isSubmitting}
              helperText="Pick a Dhaka medical center to auto-fill coordinates, or choose Other / Custom Hospital."
            >
              <option value="">-- Select a Dhaka Hospital or Custom Location --</option>
              {DHAKA_HOSPITALS.map((hospital) => (
                <option key={hospital.name} value={hospital.name}>
                  {hospital.name} ({hospital.address})
                </option>
              ))}
              <option value="__custom__">Other / Custom Hospital or Clinic</option>
            </Select>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                name="hospitalName"
                label="Hospital Name *"
                placeholder="e.g. Dhaka Medical College Hospital"
                value={hospitalName}
                onChange={(e) => {
                  setHospitalName(e.target.value);
                  clearFieldError("hospitalName");
                }}
                error={fieldErrors.hospitalName}
                maxLength={150}
                disabled={isSubmitting}
                required
              />
              <Input
                name="addressText"
                label="Hospital Address / Ward Landmark *"
                placeholder="e.g. Secretariat Rd, Emergency Gate 2"
                value={addressText}
                onChange={(e) => {
                  setAddressText(e.target.value);
                  clearFieldError("addressText");
                }}
                error={fieldErrors.addressText}
                maxLength={250}
                disabled={isSubmitting}
                required
              />
            </div>
          </div>

          {/* Interactive Location Picker */}
          <div className="pt-2 border-t border-neutral-800/80 space-y-2">
            <LocationPickerMap
              initialLat={latitude || undefined}
              initialLng={longitude || undefined}
              onChange={handleMapLocationChange}
              error={fieldErrors.latitude || fieldErrors.longitude}
              label="Hospital Geographic Location"
              description="Choosing a preset hospital sets coordinates automatically. Click the map or drag the pin to adjust exact hospital entrance coordinates."
                privacyHint="We use this location to find nearby donors."
            />
            {latitude !== 0 && longitude !== 0 && (
              <p className="text-[11px] font-mono text-neutral-400">
                Validated Coordinates: {latitude.toFixed(4)}°N, {longitude.toFixed(4)}°E
              </p>
            )}
          </div>

          {/* Emergency Deadline & Single-Donor Preference */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-neutral-800/80">
            <div className="space-y-3">
              <Select
                name="deadlinePreset"
                label="Emergency Deadline *"
                leftIcon={<Clock className="w-4 h-4" />}
                value={deadlinePreset}
                onChange={(e) => {
                  setDeadlinePreset(e.target.value);
                  clearFieldError("deadlineHours");
                }}
                error={deadlinePreset !== "custom" ? fieldErrors.deadlineHours : undefined}
                helperText="Supported deadline window: 15 minutes (0.25h) up to 72 hours."
                disabled={isSubmitting}
              >
                {DEADLINE_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </Select>

              {deadlinePreset === "custom" && (
                <Input
                  name="customDeadlineHours"
                  label="Custom Deadline (Hours) *"
                  type="number"
                  min={0.25}
                  max={72}
                  step={0.25}
                  value={customDeadlineHours}
                  onChange={(e) => {
                    setCustomDeadlineHours(e.target.value);
                    clearFieldError("deadlineHours");
                  }}
                  error={fieldErrors.deadlineHours}
                  helperText="Enter a duration between 0.25 hours (15 min) and 72 hours."
                  disabled={isSubmitting}
                  required
                />
              )}
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wider text-neutral-300">
                Donor Coordination Preference
              </span>
              <label className="flex items-start gap-3 p-3.5 rounded-lg border border-neutral-800 bg-black cursor-pointer hover:border-neutral-700 transition-colors">
                <input
                  type="checkbox"
                  name="singleDonor"
                  checked={singleDonor}
                  onChange={(e) => setSingleDonor(e.target.checked)}
                  disabled={isSubmitting}
                  className="mt-0.5 h-4 w-4 rounded border-neutral-700 bg-neutral-900 text-brand-600 focus:ring-brand-500"
                />
                <div className="space-y-0.5">
                  <span className="text-sm font-medium text-white block">
                    Limit responses to one donor
                  </span>
                  <span className="text-xs text-neutral-400 block">
                    {singleDonor ? "The first acceptance closes the search." : "One volunteer place is available per unit requested."}
                  </span>
                </div>
              </label>
            </div>
          </div>

          {/* Optional Medical Notes */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="medical-notes"
                className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-300"
              >
                <FileText className="w-3.5 h-3.5 text-neutral-400" />
                <span>Medical / Clinical Notes (Optional)</span>
              </label>
              <span className="text-[11px] font-mono text-neutral-500">
                {notes.length}/500
              </span>
            </div>
            <textarea
              id="medical-notes"
              name="notes"
              rows={3}
              maxLength={500}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                clearFieldError("notes");
              }}
              disabled={isSubmitting}
              placeholder="Optional clinical context (e.g., Ward/ICU floor, surgery timing). Kept private—never shown prematurely to browsing donors."
              className="w-full rounded-lg border border-neutral-800 hover:border-neutral-700 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25 focus:border-brand-500 disabled:bg-neutral-900 disabled:text-neutral-500"
            />
            {fieldErrors.notes && (
              <p className="text-xs font-medium text-red-400">{fieldErrors.notes}</p>
            )}
          </div>

          {/* Matching and screening */}
          <div className="p-3.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p>
                Blood group and distance help us find potential donors. Hospital staff must confirm donor eligibility and perform blood crossmatching.
              </p>
              <p className="text-amber-200/80">
                Patient names, phone numbers, and clinical notes are protected and are never shown in public search or unmatched donor alerts.
              </p>
            </div>
          </div>

          <Button
            type="submit"
            variant="danger"
            size="lg"
            fullWidth
            disabled={isSubmitting}
            className="gap-2 font-bold shadow-md shadow-brand-600/20"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Broadcasting Emergency Request...</span>
              </>
            ) : (
              <>
                <Radio className="w-4 h-4" />
                <span>Broadcast Emergency Request Now</span>
              </>
            )}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

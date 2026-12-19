import { z } from "zod";
import { BLOOD_GROUPS } from "../constants/bloodGroups";
import { phoneSchema } from "./auth";

const bangladeshPhoneInTextRegex = /01[3-9]\d{8}/;

export const bloodRequestSchema = z.object({
  patientName: z
    .string()
    .trim()
    .min(2, "Patient name must be between 2 and 100 characters")
    .max(100, "Patient name must not exceed 100 characters"),
  contactNumber: phoneSchema,
  bloodGroup: z.enum(BLOOD_GROUPS, {
    error: "Please select a valid blood group",
  }),
  unitsNeeded: z.coerce
    .number({ error: "Units needed must be a number between 1 and 10" })
    .int("Units needed must be a whole number")
    .min(1, "At least 1 unit is required")
    .max(10, "Maximum 10 units per request"),
  hospitalName: z
    .string()
    .trim()
    .min(2, "Hospital name must be between 2 and 150 characters")
    .max(150, "Hospital name must not exceed 150 characters")
    .refine((val) => !bangladeshPhoneInTextRegex.test(val), {
      message:
        "Use the Emergency Contact Number field instead of placing a phone number inside the hospital name",
    }),
  addressText: z
    .string()
    .trim()
    .min(3, "Hospital address must be between 3 and 250 characters")
    .max(250, "Hospital address must not exceed 250 characters")
    .refine((val) => !bangladeshPhoneInTextRegex.test(val), {
      message:
        "Use the Emergency Contact Number field instead of placing a phone number inside the hospital address",
    }),
  latitude: z
    .number({ error: "Please select the hospital location on the map" })
    .finite("Hospital latitude must be a valid coordinate")
    .min(20, "Hospital location must be within Bangladesh (latitude 20–27°N)")
    .max(27, "Hospital location must be within Bangladesh (latitude 20–27°N)"),
  longitude: z
    .number({ error: "Please select the hospital location on the map" })
    .finite("Hospital longitude must be a valid coordinate")
    .min(88, "Hospital location must be within Bangladesh (longitude 88–93°E)")
    .max(93, "Hospital location must be within Bangladesh (longitude 88–93°E)"),
  deadlineHours: z.coerce
    .number({ error: "Deadline duration must be between 0.25 and 72 hours" })
    .finite("Deadline duration must be a valid number of hours")
    .min(0.25, "Emergency deadline must be at least 15 minutes (0.25 hours)")
    .max(72, "Emergency deadline cannot exceed 72 hours"),
  singleDonor: z.boolean().default(true),
  notes: z
    .string()
    .trim()
    .max(500, "Medical notes must not exceed 500 characters")
    .optional()
    .default(""),
  idempotencyKey: z
    .string()
    .uuid("Submission token is invalid. Please reload the page and try again."),
});

export const cancelBloodRequestSchema = z.object({
  requestId: z.string().uuid("Invalid emergency request identifier."),
});

export type BloodRequestInput = z.infer<typeof bloodRequestSchema>;
export type CancelBloodRequestInput = z.infer<typeof cancelBloodRequestSchema>;

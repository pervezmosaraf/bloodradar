"use server";

import { createServerSupabaseClient } from "@/lib/supabase/server";
import { z } from "zod";

const contactSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  email: z.string().trim().email("Please provide a valid email address"),
  phone: z
    .string()
    .trim()
    .regex(/^01[3-9]\d{8}$/, "Phone number must be a valid 11-digit Bangladeshi number")
    .optional()
    .or(z.literal("")),
  message: z.string().trim().min(5, "Message must be at least 5 characters").max(1000),
});

export interface ContactActionResult {
  success: boolean;
  message: string;
  errors?: Record<string, string[]>;
}

export async function submitContactMessage(
  _prevState: ContactActionResult | null,
  formData: FormData
): Promise<ContactActionResult> {
  const rawData = {
    name: formData.get("name"),
    email: formData.get("email"),
    phone: formData.get("phone") || undefined,
    message: formData.get("message"),
  };

  const validation = contactSchema.safeParse(rawData);
  if (!validation.success) {
    const fieldErrors = validation.error.flatten().fieldErrors;
    return {
      success: false,
      message: "Please correct the form errors.",
      errors: fieldErrors,
    };
  }

  const { name, email, phone, message } = validation.data;

  // Check if Supabase keys are configured
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (
    !supabaseUrl ||
    supabaseUrl.includes("placeholder") ||
    !supabaseKey ||
    supabaseKey.includes("placeholder")
  ) {
    return {
      success: false,
      message: "Contact submissions are temporarily unavailable. Please try again later.",
    };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.from("contact_messages").insert([
      {
        name,
        email,
        phone: phone || null,
        message,
      },
    ]);

    if (error) {
      console.error("Contact submission failed.");
      return {
        success: false,
        message: "Your message could not be saved. Please try again.",
      };
    }

    return {
      success: true,
      message: "Thank you! Your message has been received and logged in the database.",
    };
  } catch {
    console.error("Contact submission unavailable.");
    return {
      success: false,
      message: "An unexpected error occurred while transmitting your message.",
    };
  }
}

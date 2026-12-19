"use client";

import React, { useTransition, useState } from "react";
import { Navbar } from "@/components/navigation/Navbar";
import { Footer } from "@/components/navigation/Footer";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Mail, Phone, MapPin, Send, CheckCircle2, AlertCircle } from "lucide-react";
import { submitContactMessage, ContactActionResult } from "./actions";

export default function ContactPage() {
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<ContactActionResult | null>(null);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const formElement = e.currentTarget;

    startTransition(async () => {
      const res = await submitContactMessage(null, formData);
      setResult(res);
      if (res.success) {
        formElement.reset();
      }
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-black text-neutral-100">
      <Navbar />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
        <div className="text-center space-y-2">
          <Badge variant="outline">Support & Inquiries</Badge>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">Contact BloodRadar</h1>
          <p className="text-neutral-400 text-sm max-w-lg mx-auto">
            Need assistance, have technical feedback, or want to report a clinical issue? Reach out to our emergency network operations team.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Card className="p-5 flex flex-col items-center text-center space-y-2">
            <div className="w-10 h-10 rounded-full bg-brand-500/15 text-brand-400 border border-brand-500/30 flex items-center justify-center">
              <Phone className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-white text-sm">Emergency Hotline</h3>
            <p className="text-xs text-neutral-400">24/7 National Emergency</p>
            <p className="text-sm font-semibold text-brand-400 font-mono">999 (Bangladesh)</p>
          </Card>

          <Card className="p-5 flex flex-col items-center text-center space-y-2">
            <div className="w-10 h-10 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/30 flex items-center justify-center">
              <Mail className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-white text-sm">Project Lead</h3>
            <p className="text-xs text-neutral-400">Academic / CSE 3292</p>
            <p className="text-sm font-semibold text-neutral-300">support@bloodradar.internal</p>
          </Card>

          <Card className="p-5 flex flex-col items-center text-center space-y-2">
            <div className="w-10 h-10 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <MapPin className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-white text-sm">Operations Hub</h3>
            <p className="text-xs text-neutral-400">Dhaka Medical Grid</p>
            <p className="text-sm font-semibold text-neutral-300">Dhaka, Bangladesh</p>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Send an Inquiry</CardTitle>
            <CardDescription>
              Messages are saved directly to the database <code className="text-xs bg-neutral-900 px-1 py-0.5 rounded text-brand-400">contact_messages</code> table.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {result?.success && (
              <div className="mb-6 p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-sm flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Message Sent Successfully</p>
                  <p className="text-xs text-emerald-400 mt-0.5">{result.message}</p>
                </div>
              </div>
            )}

            {result && !result.success && (
              <div className="mb-6 p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-sm flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Transmission Error</p>
                  <p className="text-xs text-red-400 mt-0.5">{result.message}</p>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label="Your Name *"
                  name="name"
                  required
                  placeholder="e.g. Dr. Sadia Rahman"
                  error={result?.errors?.name?.[0]}
                />
                <Input
                  label="Phone Number"
                  name="phone"
                  placeholder="01712345678"
                  helperText="11-digit Bangladeshi number (Optional)"
                  error={result?.errors?.phone?.[0]}
                />
              </div>

              <Input
                label="Email Address *"
                name="email"
                type="email"
                required
                placeholder="you@example.com"
                error={result?.errors?.email?.[0]}
              />

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-300">
                  Message / Feedback *
                </label>
                <textarea
                  name="message"
                  rows={4}
                  required
                  className="w-full rounded-lg border border-neutral-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25 focus:border-brand-500"
                  placeholder="Describe your inquiry, bug report, or feedback..."
                />
                {result?.errors?.message?.[0] && (
                  <p className="text-xs font-medium text-red-400 mt-1">{result.errors.message[0]}</p>
                )}
              </div>

              <Button type="submit" variant="primary" isLoading={isPending} className="gap-2">
                <Send className="w-4 h-4" />
                Submit Message
              </Button>
            </form>
          </CardContent>
        </Card>
      </main>

      <Footer />
    </div>
  );
}

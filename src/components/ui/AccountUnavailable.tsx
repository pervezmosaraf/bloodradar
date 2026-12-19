"use client";

import { AlertCircle } from "lucide-react";
import { Button } from "./Button";

interface AccountUnavailableProps {
  action: "Sign-in" | "Donor registration" | "Requester registration";
}

// A deployment without public configuration cannot accept credentials.
// Show a single recovery action before asking for any personal information.
export function AccountUnavailable({ action }: AccountUnavailableProps) {
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
      <div role="alert" className="flex items-start gap-2 text-sm text-amber-100">
        <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p className="font-semibold">{action} is temporarily unavailable.</p>
          <p className="mt-1 text-xs">Try again in a few minutes. No details have been submitted.</p>
        </div>
      </div>
      <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => window.location.reload()}>
        Try again
      </Button>
    </div>
  );
}

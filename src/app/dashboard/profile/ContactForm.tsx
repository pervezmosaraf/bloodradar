"use client";

import { useActionState } from "react";
import { saveProfile } from "./actions";

export function ContactForm({owner, name, phone}: {owner:string; name:string; phone:string}) {
  const [message, submit, pending] = useActionState(saveProfile.bind(null, owner), "");
  const field = "mt-2 w-full rounded-xl border border-neutral-700 bg-black p-3 text-base text-white focus:border-brand-400";
  return (
    <form action={submit} className="space-y-5">
      <label className="block text-sm">Full name
        <input className={field} name="fullName" defaultValue={name} autoComplete="name" minLength={2} maxLength={100} required />
      </label>
      <label className="block text-sm">Mobile number
        <input className={field} type="tel" name="phone" defaultValue={phone} autoComplete="tel-national"
          inputMode="numeric" pattern="01[3-9][0-9]{8}" title="Enter an 11-digit Bangladeshi mobile number" required />
      </label>
      <button disabled={pending} className="rounded-xl bg-brand-600 px-5 py-3 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-60">
        {pending ? "Saving…" : "Save changes"}
      </button>
      <p role="status" className={message === "Profile saved." ? "text-emerald-300" : "text-red-300"}>{pending ? "" : message}</p>
    </form>
  );
}

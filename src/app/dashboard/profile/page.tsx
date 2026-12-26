import Link from "next/link";
import { Navbar } from "@/components/navigation/Navbar";
import { getDashboardPathForRole, requireDashboardRole } from "@/lib/auth/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { DirectorySharing } from "../donor/DirectorySharing";
import { ContactForm } from "./ContactForm";

export const dynamic = "force-dynamic";

function date(value: string | null) {
  return value ? new Date(value).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dhaka",
  }) : "Not recorded";
}

function Details({rows}: {rows: [string, string | number][]}) {
  return <dl className="divide-y divide-neutral-800">{rows.map(([label,value]) => (
    <div key={label} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
      <dt className="text-neutral-400">{label}</dt><dd className="font-medium">{value}</dd>
    </div>
  ))}</dl>;
}

export default async function ProfilePage() {
  const {profile, userId, email, verifiedAt} = await requireDashboardRole(["donor", "requester"]);
  const db = await createServerSupabaseClient();
  const donor = profile.role === "donor";
  const back = getDashboardPathForRole(profile.role);
  const panel = "min-w-0 rounded-2xl border border-neutral-800 bg-[#0d0d10] p-6 space-y-4";
  let summary;
  if (donor) {
    const {data, error} = await db.from("donors")
      .select("blood_group,address_text,is_available,last_donation_date,cooldown_ends_at,is_demo")
      .eq("profile_id",userId).maybeSingle();
    const cooling = data?.cooldown_ends_at && Date.parse(data.cooldown_ends_at) > verifiedAt;
    summary = error ? <p>Could not load donor details. Please reload.</p> : !data ?
      <Link href="/become-a-donor" className="block text-brand-400 underline">Complete donor registration</Link> :
      <>
        <Details rows={[
          ["Blood group",data.blood_group],["Coverage area",data.address_text || "Not set"],
          ["Availability",cooling ? "On cooldown" : data.is_available ? "Available" : "Paused"],
          ["Last donation",date(data.last_donation_date)],
          ["Cooldown ends",cooling ? date(data.cooldown_ends_at) : "No active cooldown"],
        ]}/>
        {!data.is_demo && <DirectorySharing/>}
      </>;
  } else {
    const count = (status?: string) => {
      const query = db.from("blood_requests").select("id",{head:true,count:"exact"}).eq("requester_id",userId);
      if (status === "active") return query.in("status",["open","locked"]).gt("deadline",new Date(verifiedAt).toISOString());
      return status ? query.eq("status",status) : query;
    };
    const results = await Promise.all([count(),count("active"),count("completed"),count("cancelled")]);
    summary = results.some(r=>r.error) ? <p>Could not load your requests. Please reload.</p> :
      <Details rows={["All requests","Active","Completed","Cancelled"].map((label,i)=>[label, results[i].count ?? 0])}/>;
  }
  return <div className="min-h-screen bg-black text-white">
    <Navbar/>
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-10 [overflow-wrap:anywhere]">
      <Link href={back} className="text-sm text-neutral-300 hover:underline">← Back to dashboard</Link>
      <h1 className="text-3xl font-bold">My Profile</h1>
      <div className="grid items-start gap-6 md:grid-cols-2">
        <section className={panel}>
          <h2 className="text-xl font-bold">Account details</h2>
          <Details rows={[["Account type",donor ? "Donor" : "Requester"],["Email",email],["Member since",date(profile.created_at)]]}/>
          <ContactForm key={userId} owner={userId} name={profile.full_name || ""} phone={profile.phone || ""}/>
        </section>
        <section className={panel}>
          <h2 className="text-xl font-bold">{donor ? "Donor details" : "My requests"}</h2>
          {summary}
          <Link className="block text-sm font-semibold text-brand-400 hover:underline" href={back}>
            {donor ? "Manage alerts and donation history" : "View request history"} →
          </Link>
        </section>
      </div>
    </main>
  </div>;
}

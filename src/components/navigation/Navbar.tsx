"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils/cn";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Activity, Menu, X, ShieldAlert, Heart, User, LogOut, Droplet } from "lucide-react";
import { preferences } from "@/lib/sitePreferences";
import { createClient } from "@/lib/supabase/client";

export interface NavbarProps {
  user?: {
    email: string;
    role: "donor" | "requester" | "admin";
    fullName: string;
  } | null;
  onSignOut?: () => void;
}

export function Navbar({ user: propUser, onSignOut: propSignOut }: NavbarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signOutLockRef = useRef(false);
  const pathname = usePathname();
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [sessionUser, setActiveUser] = useState<NavbarProps["user"]>(null);
  const activeUser = propUser === undefined ? sessionUser : propUser;

  useEffect(() => {
    if (propUser !== undefined) return;

    let isMounted = true;
    let version = 0;

    // Auto-detect session from Supabase client
    async function checkAuth() {
      const current = ++version;
      try {
        const { data: authData } = await supabase.auth.getUser();
        if (!isMounted || current !== version) return;

        if (authData?.user) {
          // Query profile for role confirmation (.maybeSingle avoids 406 on missing row)
          const { data: profile } = await supabase
            .from("profiles")
            .select("full_name, role, is_active")
            .eq("id", authData.user.id)
            .maybeSingle();

          if (!isMounted || current !== version) return;

          if (!profile?.is_active || !["admin", "donor", "requester"].includes(profile.role)) {
            setActiveUser(null);
            return;
          }
          setActiveUser({
            email: authData.user.email || "",
            role: profile.role,
            fullName:
              profile?.full_name ||
              authData.user.email?.split("@")[0] ||
              "User",
          });
        } else {
          setActiveUser(null);
        }
      } catch {
        if (isMounted && current === version) setActiveUser(null);
      }
    }

    checkAuth();

    // Listen only to real auth transitions (skip INITIAL_SESSION to prevent duplicate mount queries)
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION") return;
      if (event === "SIGNED_OUT" || !session?.user) {
        version++;
        setActiveUser(null);
        return;
      }
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
        checkAuth();
      }
    });

    return () => {
      isMounted = false;
      listener?.subscription.unsubscribe();
    };
  }, [propUser, supabase]);

  const [config,setConfig]=useState<Record<string,string>>({});
  useEffect(()=>{void preferences().then(setConfig)},[]);
  const Logo=config.logo==="Heart"?Heart:config.logo==="Drop"?Droplet:Activity;
  const handleSignOut = async () => {
    if (propSignOut) {
      propSignOut();
      return;
    }
    if (signOutLockRef.current) return;
    signOutLockRef.current = true;
    setIsSigningOut(true);

    try {
      await supabase.auth.signOut();
      setActiveUser(null);
      router.replace("/");
    } finally {
      signOutLockRef.current = false;
      setIsSigningOut(false);
    }
  };

  const navLinks = [
    { label: "Find Donors", href: "/find-donors" },
    { label: "How It Works", href: "/#how-it-works" },
    { label: "About", href: "/about" },
    { label: "Contact", href: "/contact" },
  ];

  const getDashboardHref = () => {
    if (!activeUser) return "/login";
    if (activeUser.role === "donor") return "/dashboard/donor";
    if (activeUser.role === "admin") return "/dashboard/admin";
    return "/dashboard/requester";
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-neutral-800/90 bg-black/95 backdrop-blur-md">
      {config.maintenance==="On"&&<p className="bg-amber-900 text-center text-sm p-1">Maintenance in progress. New registrations are paused.</p>}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="relative w-9 h-9 rounded-xl bg-brand-600 flex items-center justify-center text-white shadow-md shadow-brand-600/30 group-hover:bg-brand-700 transition-colors">
              <Logo className="w-5 h-5 animate-pulse" />
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-emerald-500 rounded-full border-2 border-black" />
            </div>
            <div className="flex flex-col">
              <span className="text-xl font-extrabold tracking-tight text-white group-hover:text-brand-400 transition-colors">
                {config.brand?<span className="block max-w-36 truncate">{config.brand}</span>:<>Blood<span className="text-brand-500">Radar</span></>}
              </span>
              <span className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 -mt-1">
                Emergency Network
              </span>
            </div>
          </Link>

          {/* Desktop Navigation Links */}
          <nav className="hidden lg:flex items-center gap-7">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={cn(
                  "text-sm font-medium transition-colors hover:text-brand-400",
                  pathname === link.href ? "text-brand-400 font-semibold" : "text-neutral-300"
                )}
              >
                {link.label}
              </Link>
            ))}
          </nav>

          {/* Action CTAs */}
          <div className="hidden lg:flex items-center gap-3">
            <Link href="/emergency-request">
              <Button
                variant="danger"
                size="sm"
                className="gap-1.5 font-bold animate-pulse hover:animate-none shadow-sm"
              >
                <ShieldAlert className="w-4 h-4" />
                Emergency SOS
              </Button>
            </Link>

            {activeUser ? (
              <div className="flex items-center gap-2">
                <Link href={getDashboardHref()}>
                  <Button variant="secondary" size="sm" className="gap-1.5 text-xs font-semibold">
                    <User className="w-4 h-4 text-brand-400" />
                    <span>{activeUser.fullName}</span>
                    <Badge variant="default" size="sm" className="ml-1 capitalize text-[10px]">
                      {activeUser.role}
                    </Badge>
                  </Button>
                </Link>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleSignOut}
                  disabled={isSigningOut}
                  title="Sign Out"
                  className="text-neutral-400 hover:text-red-400"
                >
                  <LogOut className="w-4 h-4" />
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Link href="/login">
                  <Button variant="ghost" size="sm">
                    Sign In
                  </Button>
                </Link>
                <Link href="/become-a-donor">
                  <Button variant="outline" size="sm" className="gap-1.5 border-brand-500/40 text-brand-400 hover:bg-brand-500/10 hover:border-brand-500/60 font-semibold">
                    <Heart className="w-3.5 h-3.5 fill-brand-500 text-brand-500" />
                    Become a Donor
                  </Button>
                </Link>
              </div>
            )}
          </div>

          {/* Mobile & Tablet Menu Button */}
          <div className="flex lg:hidden items-center gap-2">
            <Link href="/emergency-request">
              <Button variant="danger" size="sm" className="px-2.5 py-1 text-xs font-bold">
                SOS
              </Button>
            </Link>
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 rounded-lg text-neutral-300 hover:text-white hover:bg-neutral-900"
              aria-label="Toggle navigation menu"
            >
              {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile & Tablet Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-b border-neutral-800 bg-[#0a0a0c] px-4 pt-3 pb-6 space-y-4 shadow-2xl">
          <nav className="flex flex-col space-y-2">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setMobileMenuOpen(false)}
                className={cn(
                  "px-3 py-2 rounded-lg text-sm font-medium transition-colors",
                  pathname === link.href ? "bg-brand-500/15 text-brand-400 font-semibold" : "text-neutral-300 hover:bg-neutral-900 hover:text-white"
                )}
              >
                {link.label}
              </Link>
            ))}
          </nav>

          <div className="pt-3 border-t border-neutral-800 flex flex-col gap-2.5">
            {activeUser ? (
              <>
                <Link href={getDashboardHref()} onClick={() => setMobileMenuOpen(false)}>
                  <Button variant="secondary" fullWidth className="gap-2">
                    <User className="w-4 h-4 text-brand-400" />
                    Dashboard ({activeUser.fullName})
                  </Button>
                </Link>
                <Button
                  variant="ghost"
                  fullWidth
                  disabled={isSigningOut}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleSignOut();
                  }}
                  className="text-red-400 hover:bg-red-500/10 gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  Sign Out
                </Button>
              </>
            ) : (
              <>
                <Link href="/login" onClick={() => setMobileMenuOpen(false)}>
                  <Button variant="outline" fullWidth>
                    Sign In
                  </Button>
                </Link>
                <Link href="/become-a-donor" onClick={() => setMobileMenuOpen(false)}>
                  <Button variant="primary" fullWidth className="gap-2">
                    <Heart className="w-4 h-4 fill-white" />
                    Register as Donor
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

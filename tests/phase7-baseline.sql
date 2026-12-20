-- Local test baseline only. Never deploy this file.
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR current_setting('data_directory') !~ '^/tmp/bloodradar-retry[.][[:alnum:]]{8}/db$'
   OR EXISTS(SELECT FROM public.profiles) THEN RAISE EXCEPTION 'Isolated local database only'; END IF;
END $$;
-- 20261116000001_auth_and_search.sql
-- Migration: 20261116000001_auth_and_search.sql
-- Description: PostGIS donor search function, RLS updates for registration, and trigger hardening.

-- 1. Enable PostGIS extension in extensions schema (matches Migration 01)
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;

-- 2. PostGIS Donor Search Function
CREATE OR REPLACE FUNCTION public.search_donors(
  p_lat double precision,
  p_lng double precision,
  p_radius_km integer DEFAULT 5,
  p_blood_group text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  label text,
  blood_group text,
  is_available boolean,
  distance_km numeric,
  is_demo boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_search_point geography;
BEGIN
  -- Strict validation on radius: only 3, 5, or 10 km permitted
  IF p_radius_km NOT IN (3, 5, 10) THEN
    RAISE EXCEPTION 'Invalid radius: %. Only 3, 5, or 10 km are supported.', p_radius_km;
  END IF;

  -- Validate Bangladesh geographic bounds
  IF p_lat < 20.0 OR p_lat > 27.0 OR p_lng < 88.0 OR p_lng > 93.0 THEN
    RAISE EXCEPTION 'Search coordinates are outside Bangladesh boundaries.';
  END IF;

  -- Construct spherical geography point (Longitude first, Latitude second)
  v_search_point := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography;

  RETURN QUERY
  SELECT
    d.id,
    ('Donor #' || upper(substr(d.id::text, 1, 4)))::text AS label,
    d.blood_group::text,
    d.is_available,
    -- Distance rounded to nearest 0.5 km (zero exact coordinate disclosure)
    (round((ST_Distance(d.location, v_search_point) / 500.0)::numeric) * 0.5)::numeric AS distance_km,
    COALESCE(d.is_demo, false) AS is_demo
  FROM public.donors d
  WHERE
    d.location IS NOT NULL
    AND d.is_available = true
    AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at <= now())
    AND (p_blood_group IS NULL OR p_blood_group = 'All' OR d.blood_group = p_blood_group)
    AND ST_DWithin(d.location, v_search_point, p_radius_km * 1000)
  ORDER BY ST_Distance(d.location, v_search_point) ASC
  LIMIT 50;
END;
$$;

-- Grant execute permissions explicitly to anon and authenticated users only
REVOKE ALL ON FUNCTION public.search_donors(double precision, double precision, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_donors(double precision, double precision, integer, text) TO anon, authenticated;

-- 3. RLS Permissions: Ensure authenticated users can register and manage their profile
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
  CREATE POLICY "Users can insert own profile" ON public.profiles
    FOR INSERT TO authenticated
    WITH CHECK (
      id = auth.uid()
      AND (role IN ('donor', 'requester') OR public.is_admin())
    );

  DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
  CREATE POLICY "Users can update own profile" ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = auth.uid())
    WITH CHECK (
      id = auth.uid()
      AND (role IN ('donor', 'requester') OR public.is_admin())
    );
END $$;

-- 4. RLS Permissions: Ensure authenticated donors can insert/update their own donor profile
-- Remove overly permissive public SELECT policy so anonymous/unauthenticated callers
-- can only discover donors through the sanitized search_donors() RPC.
ALTER TABLE public.donors ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Anyone can view active donors via search" ON public.donors;

  DROP POLICY IF EXISTS "Donors can insert own record" ON public.donors;
  CREATE POLICY "Donors can insert own record" ON public.donors
    FOR INSERT TO authenticated
    WITH CHECK (profile_id = auth.uid());

  DROP POLICY IF EXISTS "Donors can update own record" ON public.donors;
  CREATE POLICY "Donors can update own record" ON public.donors
    FOR UPDATE TO authenticated
    USING (profile_id = auth.uid())
    WITH CHECK (profile_id = auth.uid());
END $$;

-- 5. Trigger Hardening: Ensure handle_new_user defaults role to requester if unspecified
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_full_name text;
  v_phone text;
BEGIN
  -- Extract user metadata
  v_full_name := COALESCE(new.raw_user_meta_data->>'full_name', '');
  v_phone := COALESCE(NULLIF(new.raw_user_meta_data->>'phone', ''), '01700000000');

  -- Prevent privilege escalation: only 'donor' or 'requester' can be assigned via metadata
  IF new.raw_user_meta_data->>'role' = 'donor' THEN
    v_role := 'donor';
  ELSE
    v_role := 'requester';
  END IF;

  INSERT INTO public.profiles (id, email, full_name, phone, role)
  VALUES (
    new.id,
    new.email,
    v_full_name,
    v_phone,
    v_role
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    full_name = CASE WHEN profiles.full_name = '' THEN EXCLUDED.full_name ELSE profiles.full_name END,
    phone = COALESCE(profiles.phone, EXCLUDED.phone),
    role = profiles.role,
    updated_at = now();

  RETURN new;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;

-- 20261216000001_grants_and_stats_rpc.sql
-- Migration: 20261216000001_grants_and_stats_rpc.sql
-- Description: Least-privilege table/function grants, donor cooldown & demo protection,
--              SECURITY DEFINER hardening, and aggregate homepage statistics RPC.

BEGIN;

-- ==============================================================================
-- 1. SCHEMA & BASE PRIVILEGE HARDENING (Revoke implicit PUBLIC grants first)
-- ==============================================================================
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON
  public.profiles,
  public.donors,
  public.blood_requests,
  public.donor_responses,
  public.notifications,
  public.donation_history,
  public.admin_logs,
  public.system_settings,
  public.contact_messages
FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 2. SERVER-ONLY SERVICE_ROLE PRIVILEGES (Used exclusively by SUPABASE_SECRET_KEY)
-- ==============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles,
  public.donors,
  public.blood_requests,
  public.donor_responses,
  public.notifications,
  public.donation_history,
  public.admin_logs,
  public.system_settings,
  public.contact_messages
TO service_role;

-- ==============================================================================
-- 3. AUTHENTICATED USER PRIVILEGES (Enforced alongside RLS policies)
-- ==============================================================================
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.donors TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.blood_requests TO authenticated;
GRANT SELECT, INSERT ON public.donor_responses TO authenticated;
-- Users may only read notifications and mark them as read (cannot forge or delete)
GRANT SELECT, UPDATE (is_read) ON public.notifications TO authenticated;
-- Donation history is read-only for authenticated users (immutable audit record)
GRANT SELECT ON public.donation_history TO authenticated;
-- Admin logs are append-only and strictly restricted to admins via RLS is_admin()
GRANT SELECT, INSERT ON public.admin_logs TO authenticated;
GRANT SELECT, UPDATE ON public.system_settings TO authenticated;
GRANT SELECT, INSERT ON public.contact_messages TO authenticated;

-- ==============================================================================
-- 4. ANONYMOUS ROLE PRIVILEGES (Strict zero-SELECT policy on sensitive tables)
-- ==============================================================================
-- Anonymous callers discover donors exclusively via search_donors() RPC
-- and view homepage counts exclusively via get_platform_statistics() RPC.
GRANT INSERT ON public.contact_messages TO anon;
GRANT SELECT ON public.system_settings TO anon;

-- ==============================================================================
-- 5. RLS ALIGNMENT FOR NOTIFICATIONS & ANON TABLE POLICIES
-- ==============================================================================
-- Ensure notifications cannot be inserted/deleted by non-service_role clients
DROP POLICY IF EXISTS "notifications_manage_own" ON public.notifications;
DROP POLICY IF EXISTS "notifications_select_own_or_admin" ON public.notifications;
CREATE POLICY "notifications_select_own_or_admin" ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "notifications_update_read_own" ON public.notifications;
CREATE POLICY "notifications_update_read_own" ON public.notifications
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- Remove unnecessary direct anon SELECT policies superseded by get_platform_statistics()
-- and scope demo donor table reads to authenticated users only.
DROP POLICY IF EXISTS "requests_select_public_counts" ON public.blood_requests;
DROP POLICY IF EXISTS "history_select_anon" ON public.donation_history;
DROP POLICY IF EXISTS "donors_select_demo" ON public.donors;
CREATE POLICY "donors_select_demo" ON public.donors
  FOR SELECT TO authenticated
  USING (is_demo = true);

-- ==============================================================================
-- 6. HARDEN EXISTING SECURITY DEFINER FUNCTIONS (Safe search_path & execution)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (public.current_user_role() = 'admin');
$$;

CREATE OR REPLACE FUNCTION public.get_accepted_donor_contact(
  p_request_id UUID,
  p_donor_id UUID
)
RETURNS TABLE (
  donor_id UUID,
  full_name TEXT,
  phone TEXT,
  blood_group TEXT,
  responded_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requester_id UUID;
BEGIN
  SELECT br.requester_id INTO v_requester_id
  FROM public.blood_requests br
  WHERE br.id = p_request_id;

  IF v_requester_id IS NULL OR (v_requester_id != auth.uid() AND NOT public.is_admin()) THEN
    RAISE EXCEPTION 'Access Denied: You are not the authorized requester of this blood request.';
  END IF;

  RETURN QUERY
  SELECT
    d.id AS donor_id,
    COALESCE(p.full_name, d.demo_name, 'Anonymous Donor') AS full_name,
    COALESCE(p.phone, d.demo_phone) AS phone,
    d.blood_group,
    dr.responded_at
  FROM public.donor_responses dr
  JOIN public.donors d ON d.id = dr.donor_id
  LEFT JOIN public.profiles p ON p.id = d.profile_id
  WHERE dr.request_id = p_request_id
    AND dr.donor_id = p_donor_id
    AND dr.status = 'accepted';
END;
$$;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_accepted_donor_contact(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_accepted_donor_contact(UUID, UUID) TO authenticated, service_role;

-- ==============================================================================
-- 7. PROTECT DONOR COOLDOWN & VERIFICATION FIELDS FROM SELF-TAMPERING
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.protect_donor_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Allow server-side service_role, database owner/migrations, and admins
  IF auth.role() = 'service_role' OR auth.uid() IS NULL OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Authenticated users cannot forge demo flags or demo identities
    NEW.is_demo := false;
    NEW.demo_name := NULL;
    NEW.demo_phone := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Prevent tampering with ownership or demo verification flags
    IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
       OR NEW.is_demo IS DISTINCT FROM OLD.is_demo
       OR NEW.demo_name IS DISTINCT FROM OLD.demo_name
       OR NEW.demo_phone IS DISTINCT FROM OLD.demo_phone THEN
      RAISE EXCEPTION 'Access Denied: Protected donor identity or demo flags cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    -- Prevent clearing or shortening an active 90-day medical cooldown
    IF OLD.cooldown_ends_at IS NOT NULL AND OLD.cooldown_ends_at > now() THEN
      IF NEW.cooldown_ends_at IS NULL OR NEW.cooldown_ends_at < OLD.cooldown_ends_at THEN
        RAISE EXCEPTION 'Access Denied: Active 90-day donation cooldown cannot be cleared or shortened.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.last_donation_date IS DISTINCT FROM OLD.last_donation_date THEN
        RAISE EXCEPTION 'Access Denied: Last donation date cannot be altered during an active cooldown.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_donor_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_donor_fields ON public.donors;
CREATE TRIGGER trigger_protect_donor_fields
  BEFORE INSERT OR UPDATE ON public.donors
  FOR EACH ROW EXECUTE FUNCTION public.protect_donor_fields();

-- ==============================================================================
-- 8. SECURE AGGREGATE HOMEPAGE STATISTICS RPC (No PII or row data exposed)
-- ==============================================================================
DROP FUNCTION IF EXISTS public.get_platform_statistics();

CREATE OR REPLACE FUNCTION public.get_platform_statistics()
RETURNS TABLE (
  total_donors bigint,
  real_donors bigint,
  demo_donors bigint,
  active_requests bigint,
  completed_donations bigint,
  has_demo_data boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    (SELECT count(*) FROM public.donors)::bigint AS total_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = false)::bigint AS real_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = true)::bigint AS demo_donors,
    (SELECT count(*) FROM public.blood_requests WHERE status = 'open')::bigint AS active_requests,
    (SELECT count(*) FROM public.donation_history)::bigint AS completed_donations,
    EXISTS (SELECT 1 FROM public.donors WHERE is_demo = true) AS has_demo_data;
$$;

REVOKE ALL ON FUNCTION public.get_platform_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_statistics() TO anon, authenticated, service_role;

COMMIT;

-- 20261216000002_emergency_requests_phase6.sql
-- Migration: 20261216000002_emergency_requests_phase6.sql
-- Description: Hardened Phase 06 Emergency Blood Request System database foundation:
--   1. Donor profile uniqueness & fictional test-data isolation (is_test)
--   2. Internal unforgeable RPC guard schema for narrowly scoped authenticated onboarding RPC
--   3. Patient PII privacy shield (restricted blood_requests SELECT + donor alert projection RPC)
--   4. Strict active-account & inactive-admin checks, profile/donor/lifecycle/response/notification triggers
--   5. Deterministic JSONB SHA-256 idempotency hashing & patient-aware duplicate guard
--   6. Atomic create_emergency_request() (Stage 1: 3 km), cancel_blood_request(), complete_donor_onboarding()
--   7. Privacy-hardened search_donors() ("Registered Donor") & test-isolated get_platform_statistics()

BEGIN;

-- ==============================================================================
-- 1. INTERNAL UNFORGEABLE CONTEXT SCHEMA (Zero Direct Access for anon/authenticated)
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS internal;
REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS internal.trusted_rpc_context (
  txid BIGINT PRIMARY KEY,
  op TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE internal.trusted_rpc_context FROM PUBLIC, anon, authenticated;

-- ==============================================================================
-- 2. DONOR UNIQUENESS & TEST DATA ISOLATION SCHEMA
-- ==============================================================================
-- Prevent concurrent duplicate donor rows per profile while permitting NULL for demo rows
CREATE UNIQUE INDEX IF NOT EXISTS uq_donors_profile_id_not_null
  ON public.donors (profile_id)
  WHERE profile_id IS NOT NULL;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.donors
  ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.blood_requests
  ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS idempotency_key UUID NULL,
  ADD COLUMN IF NOT EXISTS request_hash TEXT NULL;

ALTER TABLE public.donation_history
  ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_blood_requests_requester_idempotency
  ON public.blood_requests (requester_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_donors_real_matching
  ON public.donors (blood_group, is_available, is_demo, is_test, cooldown_ends_at)
  WHERE location IS NOT NULL AND profile_id IS NOT NULL;

-- No historical account backfill on an empty cluster.
UPDATE public.blood_requests br
SET is_test = true
FROM public.profiles p
WHERE br.requester_id = p.id
  AND p.is_test = true
  AND br.is_test = false;

UPDATE public.donation_history dh
SET is_test = true
WHERE (
  EXISTS (SELECT 1 FROM public.donors d WHERE d.id = dh.donor_id AND d.is_test = true)
  OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = dh.requester_id AND p.is_test = true)
  OR EXISTS (SELECT 1 FROM public.blood_requests br WHERE br.id = dh.request_id AND br.is_test = true)
)
AND dh.is_test = false;

-- ==============================================================================
-- 3. NOTIFICATION DEDUPLICATION SCHEMA
-- ==============================================================================
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS request_id UUID REFERENCES public.blood_requests(id) ON DELETE CASCADE NULL,
  ADD COLUMN IF NOT EXISTS stage INT NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_request_dedup
  ON public.notifications (user_id, request_id, type, stage)
  WHERE request_id IS NOT NULL;

-- ==============================================================================
-- 4. ACTIVE-ACCOUNT AUTHORIZATION HELPERS (Inactive Admins & Inactive Users Blocked)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid()
    AND p.is_active = true;
$$;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT (p.role = 'admin' AND p.is_active = true)
      FROM public.profiles p
      WHERE p.id = auth.uid()
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- ==============================================================================
-- 5. LEAST-PRIVILEGE TABLE & COLUMN GRANTS + ACYCLIC RLS HARDENING
-- ==============================================================================
-- Profiles: direct UPDATE limited to full_name & phone for active own account
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE (full_name, phone) ON public.profiles TO authenticated;

-- Donors: authenticated users cannot delete rows or directly touch cooldown/donation-date/demo/test columns;
-- initial registration & existing updates run cleanly via complete_donor_onboarding() RPC.
REVOKE ALL ON public.donors FROM PUBLIC, anon, authenticated;
GRANT SELECT,
      INSERT (profile_id, blood_group, is_available, location, address_text),
      UPDATE (blood_group, is_available, location, address_text)
ON public.donors TO authenticated;

-- Blood requests & donor responses: authenticated users have read-only RLS SELECT access
REVOKE ALL ON public.blood_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.blood_requests TO authenticated;

REVOKE ALL ON public.donor_responses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.donor_responses TO authenticated;

-- Notifications, donation history, admin logs, settings, contact messages
REVOKE ALL ON public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE (is_read) ON public.notifications TO authenticated;

REVOKE ALL ON public.donation_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.donation_history TO authenticated;

REVOKE ALL ON public.admin_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.admin_logs TO authenticated;

REVOKE ALL ON public.system_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.system_settings TO anon, authenticated;
GRANT UPDATE ON public.system_settings TO authenticated;

REVOKE ALL ON public.contact_messages FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.contact_messages TO anon, authenticated;
GRANT SELECT ON public.contact_messages TO authenticated;

-- Affirm backend privileges for server-only service_role
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles,
  public.donors,
  public.blood_requests,
  public.donor_responses,
  public.notifications,
  public.donation_history,
  public.admin_logs,
  public.system_settings,
  public.contact_messages
TO service_role;

-- Profiles RLS: remove overlapping permissive policies that allowed direct role changes
DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = id AND is_active = true)
  WITH CHECK (
    auth.uid() = id
    AND is_active = true
    AND (role = public.current_user_role() OR public.is_admin())
  );

-- Donors RLS: remove permissive FOR ALL and direct demo-table SELECT; require active donor/admin role
DROP POLICY IF EXISTS "donors_manage_own" ON public.donors;
DROP POLICY IF EXISTS "donors_select_demo" ON public.donors;
DROP POLICY IF EXISTS "Donors can insert own record" ON public.donors;
DROP POLICY IF EXISTS "Donors can update own record" ON public.donors;

DROP POLICY IF EXISTS "donors_select_own_or_admin" ON public.donors;
CREATE POLICY "donors_select_own_or_admin" ON public.donors
  FOR SELECT TO authenticated
  USING (profile_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "donors_insert_own" ON public.donors;
CREATE POLICY "donors_insert_own" ON public.donors
  FOR INSERT TO authenticated
  WITH CHECK (
    (profile_id = auth.uid() AND public.current_user_role() IN ('donor', 'admin'))
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "donors_update_own" ON public.donors;
CREATE POLICY "donors_update_own" ON public.donors
  FOR UPDATE TO authenticated
  USING ((profile_id = auth.uid() AND public.current_user_role() IN ('donor', 'admin')) OR public.is_admin())
  WITH CHECK ((profile_id = auth.uid() AND public.current_user_role() IN ('donor', 'admin')) OR public.is_admin());

-- Blood Requests RLS: owner or active admin only; zero donor direct SELECT and zero RLS recursion
DROP POLICY IF EXISTS "requests_insert_requester" ON public.blood_requests;
DROP POLICY IF EXISTS "requests_update_own" ON public.blood_requests;
DROP POLICY IF EXISTS "requests_select_relevant" ON public.blood_requests;
CREATE POLICY "requests_select_relevant" ON public.blood_requests
  FOR SELECT TO authenticated
  USING (requester_id = auth.uid() OR public.is_admin());

-- Donor Responses RLS: remove direct client INSERT
DROP POLICY IF EXISTS "responses_insert_donor" ON public.donor_responses;

-- Notifications RLS: suppress stale active emergency alerts once closed or past deadline
DROP POLICY IF EXISTS "notifications_select_own_or_admin" ON public.notifications;
CREATE POLICY "notifications_select_own_or_admin" ON public.notifications
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      user_id = auth.uid()
      AND (
        type NOT IN ('emergency_alert', 'stage_expansion')
        OR request_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.blood_requests br
          WHERE br.id = notifications.request_id
            AND br.status = 'open'
            AND br.deadline > now()
        )
      )
    )
  );

-- ==============================================================================
-- 6. DEFENSE-IN-DEPTH PROTECTION TRIGGERS
-- ==============================================================================
-- Protect profile role, identity, active status & is_test flag
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, internal
AS $$
#variable_conflict use_column
BEGIN
  -- Allow backend service_role, auth signup trigger (auth.uid() IS NULL), active admin,
  -- or verified internal onboarding RPC within the active transaction.
  IF COALESCE(auth.role(), '') = 'service_role'
     OR auth.uid() IS NULL
     OR public.is_admin()
     OR EXISTS (
       SELECT 1 FROM internal.trusted_rpc_context tc
       WHERE tc.txid = txid_current()
         AND tc.op = 'complete_donor_onboarding'
     ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.role NOT IN ('donor', 'requester') THEN
      RAISE EXCEPTION 'Access Denied: Invalid or privileged role assignment.'
        USING ERRCODE = '42501';
    END IF;
    NEW.is_test := false;
    NEW.is_active := true;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.is_active IS DISTINCT FROM OLD.is_active
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access Denied: Profile role, identity, and status flags cannot be modified directly.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_profile_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_profile_fields ON public.profiles;
CREATE TRIGGER trigger_protect_profile_fields
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_fields();

-- Propagate admin profile is_test updates to linked donor rows
CREATE OR REPLACE FUNCTION public.sync_profile_is_test_to_donor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.donors
  SET is_test = NEW.is_test
  WHERE profile_id = NEW.id
    AND is_test IS DISTINCT FROM NEW.is_test;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_is_test_to_donor() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_sync_profile_is_test_to_donor ON public.profiles;
CREATE TRIGGER trigger_sync_profile_is_test_to_donor
  AFTER UPDATE OF is_test ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.sync_profile_is_test_to_donor();

-- Harden protect_donor_fields(): block direct client modifications to cooldown/donation-date/demo/test fields unconditionally
-- and require active donor/admin profile on both INSERT and UPDATE.
CREATE OR REPLACE FUNCTION public.protect_donor_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, internal
AS $$
#variable_conflict use_column
DECLARE
  v_profile_role TEXT;
  v_profile_active BOOLEAN;
  v_profile_is_test BOOLEAN;
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role'
     OR auth.uid() IS NULL
     OR public.is_admin()
     OR EXISTS (
       SELECT 1 FROM internal.trusted_rpc_context tc
       WHERE tc.txid = txid_current()
         AND tc.op = 'complete_donor_onboarding'
     ) THEN
    RETURN NEW;
  END IF;

  SELECT p.role, p.is_active, p.is_test
  INTO v_profile_role, v_profile_active, v_profile_is_test
  FROM public.profiles p
  WHERE p.id = NEW.profile_id;

  IF v_profile_role IS NULL OR v_profile_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Access Denied: Active user profile required for donor operations.'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_role NOT IN ('donor', 'admin') THEN
    RAISE EXCEPTION 'Access Denied: Profile role must be donor for donor record management.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_test := COALESCE(v_profile_is_test, false);
    NEW.is_demo := false;
    NEW.demo_name := NULL;
    NEW.demo_phone := NULL;
    NEW.last_donation_date := NULL;
    NEW.cooldown_ends_at := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
       OR NEW.is_demo IS DISTINCT FROM OLD.is_demo
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.demo_name IS DISTINCT FROM OLD.demo_name
       OR NEW.demo_phone IS DISTINCT FROM OLD.demo_phone
       OR NEW.last_donation_date IS DISTINCT FROM OLD.last_donation_date
       OR NEW.cooldown_ends_at IS DISTINCT FROM OLD.cooldown_ends_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access Denied: Protected donor cooldown, donation history, identity, or demo/test fields cannot be modified directly.'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.cooldown_ends_at IS NOT NULL
       AND OLD.cooldown_ends_at > now()
       AND NEW.is_available = true THEN
      RAISE EXCEPTION 'Access Denied: Donor availability cannot be enabled during an active 90-day medical cooldown.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_donor_fields() FROM PUBLIC;

-- Enforce emergency request immutability, deadline authority & valid transitions:
--   open -> locked (only before deadline)
--   open -> expired (only after deadline)
--   open -> cancelled
--   locked -> completed
CREATE OR REPLACE FUNCTION public.protect_blood_request_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status != 'open' THEN
      RAISE EXCEPTION 'New emergency requests must start with status open.'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.deadline <= now() OR NEW.needed_by <= now() THEN
      RAISE EXCEPTION 'Emergency request deadline must be strictly in the future.'
        USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
       OR NEW.patient_name IS DISTINCT FROM OLD.patient_name
       OR NEW.contact_number IS DISTINCT FROM OLD.contact_number
       OR NEW.blood_group IS DISTINCT FROM OLD.blood_group
       OR NEW.units_needed IS DISTINCT FROM OLD.units_needed
       OR NEW.hospital_name IS DISTINCT FROM OLD.hospital_name
       OR NEW.location IS DISTINCT FROM OLD.location
       OR NEW.address_text IS DISTINCT FROM OLD.address_text
       OR NEW.needed_by IS DISTINCT FROM OLD.needed_by
       OR NEW.deadline IS DISTINCT FROM OLD.deadline
       OR NEW.single_donor IS DISTINCT FROM OLD.single_donor
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access Denied: Immutable emergency request attributes cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status = 'open'
       AND (NEW.current_stage IS DISTINCT FROM OLD.current_stage OR NEW.current_radius_km IS DISTINCT FROM OLD.current_radius_km)
       AND OLD.deadline <= now() THEN
      RAISE EXCEPTION 'Expired emergency requests cannot be expanded to later stages.'
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'open' AND NEW.status IN ('locked', 'cancelled', 'expired') THEN
        IF NEW.status = 'locked' AND OLD.deadline <= now() THEN
          RAISE EXCEPTION 'Emergency request deadline has already passed and cannot be accepted.'
            USING ERRCODE = '22023';
        END IF;
        IF NEW.status = 'expired' AND OLD.deadline > now() THEN
          RAISE EXCEPTION 'Emergency request cannot transition to expired before its deadline.'
            USING ERRCODE = '22023';
        END IF;
      ELSIF OLD.status = 'locked' AND NEW.status = 'completed' THEN
        NULL; -- permitted completion transition
      ELSE
        RAISE EXCEPTION 'Invalid emergency request status transition: % -> %', OLD.status, NEW.status
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_blood_request_lifecycle() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_blood_request_lifecycle ON public.blood_requests;
CREATE TRIGGER trigger_protect_blood_request_lifecycle
  BEFORE INSERT OR UPDATE ON public.blood_requests
  FOR EACH ROW EXECUTE FUNCTION public.protect_blood_request_lifecycle();

-- Separate donor_responses creation eligibility (INSERT) from status transition lifecycle (UPDATE)
-- so future acceptance/cancellation/expiration/decline closure workflows operate cleanly.
CREATE OR REPLACE FUNCTION public.protect_donor_responses()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_req_status TEXT;
  v_req_deadline TIMESTAMPTZ;
  v_req_is_test BOOLEAN;
  v_donor_available BOOLEAN;
  v_donor_cooldown TIMESTAMPTZ;
  v_donor_is_demo BOOLEAN;
  v_donor_is_test BOOLEAN;
  v_donor_active BOOLEAN;
  v_profile_role TEXT;
  v_profile_is_test BOOLEAN;
BEGIN
  SELECT br.status, br.deadline, br.is_test
  INTO v_req_status, v_req_deadline, v_req_is_test
  FROM public.blood_requests br
  WHERE br.id = NEW.request_id;

  IF v_req_status IS NULL THEN
    RAISE EXCEPTION 'Referenced emergency request does not exist.' USING ERRCODE = '23503';
  END IF;

  SELECT d.is_available, d.cooldown_ends_at, d.is_demo, d.is_test, p.is_active, p.role, p.is_test
  INTO v_donor_available, v_donor_cooldown, v_donor_is_demo, v_donor_is_test, v_donor_active, v_profile_role, v_profile_is_test
  FROM public.donors d
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE d.id = NEW.donor_id;

  IF TG_OP = 'INSERT' THEN
    IF v_req_status != 'open' OR v_req_deadline <= now() THEN
      RAISE EXCEPTION 'Donor responses cannot be created for inactive or expired emergency requests.'
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status != 'pending' THEN
      RAISE EXCEPTION 'New matched donor responses must initialize with pending status.'
        USING ERRCODE = '22023';
    END IF;

    IF v_donor_available IS NOT TRUE
       OR v_donor_active IS NOT TRUE
       OR v_profile_role != 'donor'
       OR v_donor_is_demo = true
       OR v_donor_is_test IS DISTINCT FROM v_req_is_test
       OR v_profile_is_test IS DISTINCT FROM v_req_is_test
       OR (v_donor_cooldown IS NOT NULL AND v_donor_cooldown > now()) THEN
      RAISE EXCEPTION 'Donor is ineligible or isolated from this emergency request.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.donor_id IS DISTINCT FROM OLD.donor_id THEN
      RAISE EXCEPTION 'Access Denied: Donor response identity keys cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
        -- Acceptance requires an open, unexpired request and an active, eligible, non-cooldown donor
        IF v_req_status != 'open' OR v_req_deadline <= now() THEN
          RAISE EXCEPTION 'Cannot accept an inactive or expired emergency request.'
            USING ERRCODE = '22023';
        END IF;

        IF v_donor_available IS NOT TRUE
           OR v_donor_active IS NOT TRUE
           OR v_profile_role != 'donor'
           OR v_donor_is_demo = true
           OR v_donor_is_test IS DISTINCT FROM v_req_is_test
           OR v_profile_is_test IS DISTINCT FROM v_req_is_test
           OR (v_donor_cooldown IS NOT NULL AND v_donor_cooldown > now()) THEN
          RAISE EXCEPTION 'Donor is not eligible to accept this emergency request.'
            USING ERRCODE = '42501';
        END IF;
      ELSIF OLD.status = 'pending' AND NEW.status = 'declined' THEN
        -- Closing or declining a pending response is permitted even when parent request is locked, cancelled, or expired
        NULL;
      ELSE
        RAISE EXCEPTION 'Invalid donor response status transition: % -> %', OLD.status, NEW.status
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_donor_responses() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_donor_responses ON public.donor_responses;
CREATE TRIGGER trigger_protect_donor_responses
  BEFORE INSERT OR UPDATE ON public.donor_responses
  FOR EACH ROW EXECUTE FUNCTION public.protect_donor_responses();

-- Ensure donation_history preserves immutable audit integrity and test/real isolation
CREATE OR REPLACE FUNCTION public.protect_donation_history_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_donor_is_test BOOLEAN;
  v_requester_is_test BOOLEAN;
  v_request_is_test BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT d.is_test INTO v_donor_is_test FROM public.donors d WHERE d.id = NEW.donor_id;
    SELECT p.is_test INTO v_requester_is_test FROM public.profiles p WHERE p.id = NEW.requester_id;

    IF v_donor_is_test IS NULL OR v_requester_is_test IS NULL THEN
      RAISE EXCEPTION 'Invalid donor or requester reference in donation history.'
        USING ERRCODE = '23503';
    END IF;

    IF NEW.request_id IS NOT NULL THEN
      SELECT br.is_test INTO v_request_is_test FROM public.blood_requests br WHERE br.id = NEW.request_id;
      IF v_request_is_test IS NULL THEN
        RAISE EXCEPTION 'Invalid emergency request reference in donation history.'
          USING ERRCODE = '23503';
      END IF;
      IF v_donor_is_test IS DISTINCT FROM v_request_is_test
         OR v_requester_is_test IS DISTINCT FROM v_request_is_test THEN
        RAISE EXCEPTION 'Cross-environment donation history records are not permitted.'
          USING ERRCODE = '42501';
      END IF;
      NEW.is_test := v_request_is_test;
    ELSE
      IF v_donor_is_test IS DISTINCT FROM v_requester_is_test THEN
        RAISE EXCEPTION 'Cross-environment donation history records are not permitted.'
          USING ERRCODE = '42501';
      END IF;
      NEW.is_test := v_donor_is_test;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.donor_id IS DISTINCT FROM OLD.donor_id
       OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access Denied: Donation history audit records are immutable.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_donation_history_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_donation_history ON public.donation_history;
CREATE TRIGGER trigger_protect_donation_history
  BEFORE INSERT OR UPDATE ON public.donation_history
  FOR EACH ROW EXECUTE FUNCTION public.protect_donation_history_fields();

-- Prevent cross-environment notification delivery or active emergency alerts on closed/expired requests
CREATE OR REPLACE FUNCTION public.protect_notifications_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_user_is_test BOOLEAN;
  v_req_is_test BOOLEAN;
  v_req_status TEXT;
  v_req_deadline TIMESTAMPTZ;
BEGIN
  IF NEW.request_id IS NOT NULL THEN
    SELECT p.is_test INTO v_user_is_test FROM public.profiles p WHERE p.id = NEW.user_id;
    SELECT br.is_test, br.status, br.deadline
    INTO v_req_is_test, v_req_status, v_req_deadline
    FROM public.blood_requests br
    WHERE br.id = NEW.request_id;

    IF v_user_is_test IS NULL OR v_req_is_test IS NULL THEN
      RAISE EXCEPTION 'Invalid user or request reference for notification.' USING ERRCODE = '23503';
    END IF;

    IF v_user_is_test IS DISTINCT FROM v_req_is_test THEN
      RAISE EXCEPTION 'Cross-environment notification delivery is prohibited.' USING ERRCODE = '42501';
    END IF;

    IF NEW.type IN ('emergency_alert', 'stage_expansion')
       AND (v_req_status != 'open' OR v_req_deadline <= now()) THEN
      RAISE EXCEPTION 'Active emergency notifications cannot be created for inactive or expired requests.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_notifications_integrity() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_notifications_integrity ON public.notifications;
CREATE TRIGGER trigger_protect_notifications_integrity
  BEFORE INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.protect_notifications_integrity();

-- ==============================================================================
-- 7. RBC COMPATIBILITY HELPER FUNCTION
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.get_compatible_donor_groups(p_blood_group TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  CASE p_blood_group
    WHEN 'A+'  THEN RETURN ARRAY['A+', 'A-', 'O+', 'O-'];
    WHEN 'A-'  THEN RETURN ARRAY['A-', 'O-'];
    WHEN 'B+'  THEN RETURN ARRAY['B+', 'B-', 'O+', 'O-'];
    WHEN 'B-'  THEN RETURN ARRAY['B-', 'O-'];
    WHEN 'AB+' THEN RETURN ARRAY['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
    WHEN 'AB-' THEN RETURN ARRAY['AB-', 'A-', 'B-', 'O-'];
    WHEN 'O+'  THEN RETURN ARRAY['O+', 'O-'];
    WHEN 'O-'  THEN RETURN ARRAY['O-'];
    ELSE
      RAISE EXCEPTION 'Invalid blood group: %', p_blood_group
        USING ERRCODE = '22023';
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.get_compatible_donor_groups(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_compatible_donor_groups(TEXT) TO authenticated, service_role;

-- ==============================================================================
-- 8. AUTHENTICATED DONOR ONBOARDING & UPDATE RPC (Preserves Phase 05 Registration)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.complete_donor_onboarding(
  p_full_name TEXT,
  p_phone TEXT,
  p_blood_group TEXT,
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_address_text TEXT,
  p_is_available BOOLEAN DEFAULT true,
  p_last_donation_date DATE DEFAULT NULL,
  p_convert_from_requester BOOLEAN DEFAULT false
)
RETURNS TABLE (
  donor_id UUID,
  profile_role TEXT,
  is_available BOOLEAN,
  cooldown_ends_at TIMESTAMPTZ,
  is_test BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, internal
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID;
  v_profile public.profiles%ROWTYPE;
  v_donor public.donors%ROWTYPE;
  v_full_name TEXT;
  v_phone TEXT;
  v_blood_group TEXT;
  v_address_text TEXT;
  v_target_role TEXT;
  v_location extensions.geography;
  v_cooldown_ends_at TIMESTAMPTZ;
  v_effective_available BOOLEAN;
  v_last_donation_date DATE;
  v_result_donor_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to complete donor registration.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('donor_onboarding:' || v_uid::text));

  SELECT * INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found. Please sign up first.'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Access Denied: Inactive accounts cannot register or update donor profiles.'
      USING ERRCODE = '42501';
  END IF;

  -- Validate inputs strictly server-side
  v_full_name := trim(COALESCE(p_full_name, ''));
  v_phone := trim(COALESCE(p_phone, ''));
  v_blood_group := trim(COALESCE(p_blood_group, ''));
  v_address_text := trim(COALESCE(p_address_text, ''));

  IF char_length(v_full_name) < 2 OR char_length(v_full_name) > 100 THEN
    RAISE EXCEPTION 'Full name must be between 2 and 100 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_phone !~ '^01[3-9][0-9]{8}$' THEN
    RAISE EXCEPTION 'Phone number must be a valid 11-digit Bangladeshi mobile number.' USING ERRCODE = '22023';
  END IF;
  IF v_blood_group NOT IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-') THEN
    RAISE EXCEPTION 'Invalid blood group selected.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_address_text) < 3 OR char_length(v_address_text) > 200 THEN
    RAISE EXCEPTION 'Area / Landmark Note must be between 3 and 200 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < 20.0 OR p_latitude > 27.0
     OR p_longitude < 88.0 OR p_longitude > 93.0 THEN
    RAISE EXCEPTION 'Coverage location must be within Bangladesh boundaries.' USING ERRCODE = '22023';
  END IF;
  IF p_last_donation_date IS NOT NULL AND p_last_donation_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'Last donation date cannot be in the future.' USING ERRCODE = '22023';
  END IF;

  -- Strict role validation & explicit requester-to-donor opt-in (admins keep admin role)
  IF v_profile.role = 'admin' THEN
    v_target_role := 'admin';
  ELSIF v_profile.role = 'donor' THEN
    v_target_role := 'donor';
  ELSIF v_profile.role = 'requester' THEN
    IF COALESCE(p_convert_from_requester, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Access Denied: Explicit authorization is required to convert a requester account to donor.'
        USING ERRCODE = '42501';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.blood_requests br
      WHERE br.requester_id = v_uid
        AND br.status = 'open'
        AND br.deadline > now()
    ) THEN
      RAISE EXCEPTION 'Cannot convert to donor role while you have active open emergency blood requests.'
        USING ERRCODE = '22023';
    END IF;
    v_target_role := 'donor';
  ELSE
    RAISE EXCEPTION 'Access Denied: Unsupported account role.'
      USING ERRCODE = '42501';
  END IF;

  v_location := extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326)::extensions.geography;

  -- Authorize this single trusted transaction inside internal.trusted_rpc_context
  INSERT INTO internal.trusted_rpc_context (txid, op)
  VALUES (txid_current(), 'complete_donor_onboarding')
  ON CONFLICT (txid) DO UPDATE SET op = EXCLUDED.op;

  UPDATE public.profiles
  SET
    full_name = v_full_name,
    phone = v_phone,
    role = v_target_role,
    updated_at = now()
  WHERE id = v_uid;

  SELECT * INTO v_donor
  FROM public.donors d
  WHERE d.profile_id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    -- Existing donor updates preserve server-held cooldown and last_donation_date untouched
    v_last_donation_date := v_donor.last_donation_date;
    v_cooldown_ends_at := v_donor.cooldown_ends_at;
    IF v_cooldown_ends_at IS NOT NULL AND v_cooldown_ends_at > now() THEN
      v_effective_available := false;
    ELSE
      v_effective_available := COALESCE(p_is_available, v_donor.is_available, true);
    END IF;

    UPDATE public.donors
    SET
      blood_group = v_blood_group,
      location = v_location,
      address_text = v_address_text,
      is_available = v_effective_available,
      updated_at = now()
    WHERE id = v_donor.id;

    v_result_donor_id := v_donor.id;
  ELSE
    -- Initial registration: compute 90-day cooldown server-side if prior donation is declared
    v_last_donation_date := p_last_donation_date;
    IF v_last_donation_date IS NOT NULL
       AND (v_last_donation_date::timestamptz + interval '90 days') > now() THEN
      v_cooldown_ends_at := v_last_donation_date::timestamptz + interval '90 days';
      v_effective_available := false;
    ELSE
      v_cooldown_ends_at := NULL;
      v_effective_available := COALESCE(p_is_available, true);
    END IF;

    INSERT INTO public.donors (
      profile_id,
      blood_group,
      is_available,
      location,
      address_text,
      last_donation_date,
      cooldown_ends_at,
      is_demo,
      is_test
    )
    VALUES (
      v_uid,
      v_blood_group,
      v_effective_available,
      v_location,
      v_address_text,
      v_last_donation_date,
      v_cooldown_ends_at,
      false,
      COALESCE(v_profile.is_test, false)
    )
    RETURNING id INTO v_result_donor_id;
  END IF;

  DELETE FROM internal.trusted_rpc_context WHERE txid = txid_current();

  RETURN QUERY SELECT
    v_result_donor_id,
    v_target_role,
    v_effective_available,
    v_cooldown_ends_at,
    COALESCE(v_profile.is_test, false);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_donor_onboarding(
  TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, BOOLEAN, DATE, BOOLEAN
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_donor_onboarding(
  TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, BOOLEAN, DATE, BOOLEAN
) TO authenticated, service_role;

-- ==============================================================================
-- 9. DONOR-FACING RESTRICTED EMERGENCY ALERT PROJECTION (Zero Patient PII)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.get_donor_emergency_alerts()
RETURNS TABLE (
  response_id UUID,
  request_id UUID,
  response_status TEXT,
  blood_group TEXT,
  units_needed INT,
  hospital_name TEXT,
  address_text TEXT,
  current_stage INT,
  current_radius_km NUMERIC,
  deadline TIMESTAMPTZ,
  distance_km NUMERIC,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
#variable_conflict use_column
DECLARE
  v_caller_id UUID;
  v_donor_id UUID;
  v_donor_location extensions.geography;
  v_donor_is_test BOOLEAN;
  v_profile_role TEXT;
  v_profile_active BOOLEAN;
  v_profile_is_test BOOLEAN;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active, p.is_test
  INTO v_profile_role, v_profile_active, v_profile_is_test
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF v_profile_role IS NULL OR v_profile_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.' USING ERRCODE = '42501';
  END IF;

  IF v_profile_role NOT IN ('donor', 'admin') THEN
    RAISE EXCEPTION 'Access Denied: Donor role required.' USING ERRCODE = '42501';
  END IF;

  SELECT d.id, d.location, d.is_test
  INTO v_donor_id, v_donor_location, v_donor_is_test
  FROM public.donors d
  WHERE d.profile_id = v_caller_id;

  IF v_donor_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    dr.id AS response_id,
    br.id AS request_id,
    dr.status AS response_status,
    br.blood_group,
    br.units_needed,
    regexp_replace(br.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g') AS hospital_name,
    regexp_replace(br.address_text, '01[3-9][0-9]{8}', '[redacted]', 'g') AS address_text,
    br.current_stage,
    br.current_radius_km,
    br.deadline,
    GREATEST(
      0.5,
      round((extensions.ST_Distance(br.location, v_donor_location) / 500.0)::numeric) * 0.5
    )::numeric AS distance_km,
    br.created_at
  FROM public.donor_responses dr
  JOIN public.blood_requests br ON br.id = dr.request_id
  WHERE dr.donor_id = v_donor_id
    AND dr.status = 'pending'
    AND br.status = 'open'
    AND br.deadline > now()
    AND br.is_test = COALESCE(v_donor_is_test, v_profile_is_test, false)
  ORDER BY br.created_at DESC
  LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION public.get_donor_emergency_alerts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_donor_emergency_alerts() TO authenticated, service_role;

-- ==============================================================================
-- 10. ATOMIC EMERGENCY REQUEST CREATION + STAGE 1 (3 KM) DONOR MATCHING RPC
-- ==============================================================================
DROP FUNCTION IF EXISTS public.create_emergency_request(
  TEXT, TEXT, TEXT, INT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, NUMERIC, BOOLEAN, TEXT, UUID
);

CREATE OR REPLACE FUNCTION public.create_emergency_request(
  p_patient_name TEXT,
  p_contact_number TEXT,
  p_blood_group TEXT,
  p_units_needed INT,
  p_hospital_name TEXT,
  p_address_text TEXT,
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_idempotency_key UUID,
  p_deadline_hours NUMERIC DEFAULT 4,
  p_single_donor BOOLEAN DEFAULT true,
  p_notes TEXT DEFAULT NULL
)
RETURNS TABLE (
  request_id UUID,
  status TEXT,
  current_stage INT,
  current_radius_km NUMERIC,
  deadline TIMESTAMPTZ,
  matched_donors_count INT,
  is_test BOOLEAN,
  is_duplicate BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
#variable_conflict use_column
DECLARE
  v_requester_id UUID;
  v_requester_role TEXT;
  v_requester_active BOOLEAN;
  v_requester_is_test BOOLEAN;
  v_patient_name TEXT;
  v_contact_number TEXT;
  v_blood_group TEXT;
  v_hospital_name TEXT;
  v_address_text TEXT;
  v_notes TEXT;
  v_single_donor BOOLEAN;
  v_now TIMESTAMPTZ;
  v_deadline TIMESTAMPTZ;
  v_stage_duration INT := 600;
  v_demo_mode JSONB;
  v_stage_durations JSONB;
  v_location extensions.geography;
  v_compatible_groups TEXT[];
  v_payload_hash TEXT;
  v_existing RECORD;
  v_new_request_id UUID;
  v_matched_count INT := 0;
  v_notified_count INT := 0;
BEGIN
  -- 1. Verify authenticated, active requester from trusted database records
  v_requester_id := auth.uid();
  IF v_requester_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create an emergency blood request.'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active, p.is_test
  INTO v_requester_role, v_requester_active, v_requester_is_test
  FROM public.profiles p
  WHERE p.id = v_requester_id;

  IF v_requester_role IS NULL OR v_requester_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_requester_role != 'requester' THEN
    RAISE EXCEPTION 'Only authorized requester accounts may broadcast emergency blood requests.'
      USING ERRCODE = '42501';
  END IF;

  v_requester_is_test := COALESCE(v_requester_is_test, false);

  -- 2. Normalize and validate inputs strictly on the server
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'A valid idempotency key is required for emergency request submission.'
      USING ERRCODE = '22023';
  END IF;

  v_patient_name := trim(COALESCE(p_patient_name, ''));
  v_contact_number := trim(COALESCE(p_contact_number, ''));
  v_blood_group := trim(COALESCE(p_blood_group, ''));
  v_hospital_name := trim(COALESCE(p_hospital_name, ''));
  v_address_text := trim(COALESCE(p_address_text, ''));
  v_single_donor := COALESCE(p_single_donor, true);
  v_notes := NULLIF(trim(COALESCE(p_notes, '')), '');

  IF char_length(v_patient_name) < 2 OR char_length(v_patient_name) > 100 THEN
    RAISE EXCEPTION 'Patient name must be between 2 and 100 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_contact_number !~ '^01[3-9][0-9]{8}$' THEN
    RAISE EXCEPTION 'Contact number must be a valid 11-digit Bangladeshi mobile number.' USING ERRCODE = '22023';
  END IF;
  v_compatible_groups := public.get_compatible_donor_groups(v_blood_group);

  IF p_units_needed IS NULL OR p_units_needed < 1 OR p_units_needed > 10 THEN
    RAISE EXCEPTION 'Units needed must be between 1 and 10.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_hospital_name) < 2 OR char_length(v_hospital_name) > 150 THEN
    RAISE EXCEPTION 'Hospital name must be between 2 and 150 characters.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_address_text) < 3 OR char_length(v_address_text) > 250 THEN
    RAISE EXCEPTION 'Hospital address must be between 3 and 250 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_hospital_name ~ '01[3-9][0-9]{8}' OR v_address_text ~ '01[3-9][0-9]{8}' THEN
    RAISE EXCEPTION 'Please use the dedicated contact number field instead of placing phone numbers inside hospital or address text.'
      USING ERRCODE = '22023';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < 20.0 OR p_latitude > 27.0
     OR p_longitude < 88.0 OR p_longitude > 93.0 THEN
    RAISE EXCEPTION 'Hospital coordinates must be within Bangladesh boundaries.' USING ERRCODE = '22023';
  END IF;
  IF p_deadline_hours IS NULL OR p_deadline_hours < 0.25 OR p_deadline_hours > 72 THEN
    RAISE EXCEPTION 'Emergency deadline must be between 15 minutes (0.25 hours) and 72 hours.' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'Medical notes must not exceed 500 characters.' USING ERRCODE = '22023';
  END IF;

  -- Deterministic structured JSONB SHA-256 fingerprint to prevent delimiter-ambiguity collisions
  v_payload_hash := encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'patient_name', lower(v_patient_name),
          'contact_number', v_contact_number,
          'blood_group', v_blood_group,
          'units_needed', p_units_needed,
          'hospital_name', lower(v_hospital_name),
          'address_text', lower(v_address_text),
          'latitude', round(p_latitude::numeric, 6),
          'longitude', round(p_longitude::numeric, 6),
          'deadline_hours', round(p_deadline_hours::numeric, 2),
          'single_donor', v_single_donor,
          'notes', COALESCE(v_notes, '')
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  -- 3. Serialize per-requester creation to prevent concurrent duplicates
  PERFORM pg_advisory_xact_lock(hashtext('create_emergency_request:' || v_requester_id::text));

  SELECT
    br.id,
    br.status,
    br.current_stage,
    br.current_radius_km,
    br.deadline,
    br.is_test,
    br.request_hash
  INTO v_existing
  FROM public.blood_requests br
  WHERE br.requester_id = v_requester_id
    AND br.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflict: submitted request details do not match original payload.'
        USING ERRCODE = '23505';
    END IF;

    SELECT count(*)::int INTO v_matched_count
    FROM public.donor_responses dr
    WHERE dr.request_id = v_existing.id;

    RETURN QUERY SELECT
      v_existing.id,
      v_existing.status,
      v_existing.current_stage,
      v_existing.current_radius_km,
      v_existing.deadline,
      v_matched_count,
      v_existing.is_test,
      true;
    RETURN;
  END IF;

  -- Rapid-double-submit guard scoped to same patient + contact + blood group + hospital
  IF EXISTS (
    SELECT 1
    FROM public.blood_requests br
    WHERE br.requester_id = v_requester_id
      AND br.status = 'open'
      AND br.deadline > now()
      AND br.blood_group = v_blood_group
      AND lower(trim(br.hospital_name)) = lower(v_hospital_name)
      AND lower(trim(br.patient_name)) = lower(v_patient_name)
      AND br.contact_number = v_contact_number
      AND br.created_at > now() - interval '2 minutes'
  ) THEN
    RAISE EXCEPTION 'An active emergency request for patient % (%) at % was already submitted moments ago.', v_patient_name, v_blood_group, v_hospital_name
      USING ERRCODE = '23505';
  END IF;

  -- 4. Server-authoritative timestamps and isolated stage duration
  v_now := now();
  v_deadline := v_now + make_interval(secs => round(p_deadline_hours * 3600)::int);

  SELECT value INTO v_stage_durations FROM public.system_settings WHERE key = 'stage_durations';

  IF v_requester_is_test = true THEN
    SELECT value INTO v_demo_mode FROM public.system_settings WHERE key = 'demo_mode';
    IF COALESCE((v_demo_mode->>'enabled')::boolean, false) THEN
      v_stage_duration := GREATEST(10, COALESCE((v_demo_mode->>'stage_duration_sec')::int, 30));
    ELSE
      v_stage_duration := GREATEST(60, COALESCE((v_stage_durations->>'stage1_sec')::int, 600));
    END IF;
  ELSE
    v_stage_duration := GREATEST(60, COALESCE((v_stage_durations->>'stage1_sec')::int, 600));
  END IF;

  v_location := extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326)::extensions.geography;

  -- 5. Insert blood request starting at Stage 1 (3 km)
  INSERT INTO public.blood_requests (
    requester_id,
    patient_name,
    contact_number,
    blood_group,
    units_needed,
    hospital_name,
    location,
    address_text,
    needed_by,
    deadline,
    current_stage,
    current_radius_km,
    stage_duration_seconds,
    stage_started_at,
    status,
    single_donor,
    notes,
    is_test,
    idempotency_key,
    request_hash,
    created_at,
    updated_at
  )
  VALUES (
    v_requester_id,
    v_patient_name,
    v_contact_number,
    v_blood_group,
    p_units_needed,
    v_hospital_name,
    v_location,
    v_address_text,
    v_deadline,
    v_deadline,
    1,
    3.0,
    v_stage_duration,
    v_now,
    'open',
    v_single_donor,
    v_notes,
    v_requester_is_test,
    p_idempotency_key,
    v_payload_hash,
    v_now,
    v_now
  )
  RETURNING id INTO v_new_request_id;

  -- 6. Initial Stage 1 (3 km) PostGIS matching (strictly active donor-role profiles)
  WITH eligible_donors AS (
    SELECT d.id AS donor_id, d.profile_id
    FROM public.donors d
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE d.location IS NOT NULL
      AND d.is_available = true
      AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at <= v_now)
      AND d.blood_group = ANY(v_compatible_groups)
      AND d.is_demo = false
      AND d.is_test = v_requester_is_test
      AND d.profile_id IS NOT NULL
      AND d.profile_id != v_requester_id
      AND p.is_active = true
      AND p.role = 'donor'
      AND p.is_test = v_requester_is_test
      AND extensions.ST_DWithin(d.location, v_location, 3000)
    ORDER BY extensions.ST_Distance(d.location, v_location) ASC
    LIMIT 50
  ),
  inserted_responses AS (
    INSERT INTO public.donor_responses (request_id, donor_id, status)
    SELECT v_new_request_id, ed.donor_id, 'pending'
    FROM eligible_donors ed
    ON CONFLICT ON CONSTRAINT uq_request_donor_response DO NOTHING
    RETURNING donor_id
  ),
  inserted_notifications AS (
    INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
    SELECT
      ed.profile_id,
      v_new_request_id,
      1,
      format(
        'Urgent %s Blood Needed (%s unit%s)',
        v_blood_group,
        p_units_needed,
        CASE WHEN p_units_needed > 1 THEN 's' ELSE '' END
      ),
      format(
        'Preliminary proximity match within 3 km at %s. On-site hospital screening and crossmatching are required before donation.',
        regexp_replace(v_hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')
      ),
      'emergency_alert',
      '/dashboard/donor'
    FROM inserted_responses ir
    JOIN eligible_donors ed ON ed.donor_id = ir.donor_id
    ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING
    RETURNING id
  )
  SELECT
    (SELECT count(*)::int FROM inserted_responses),
    (SELECT count(*)::int FROM inserted_notifications)
  INTO v_matched_count, v_notified_count;

  RETURN QUERY SELECT
    v_new_request_id,
    'open'::text,
    1,
    3.0::numeric,
    v_deadline,
    v_matched_count,
    v_requester_is_test,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.create_emergency_request(
  TEXT, TEXT, TEXT, INT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, UUID, NUMERIC, BOOLEAN, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_emergency_request(
  TEXT, TEXT, TEXT, INT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, UUID, NUMERIC, BOOLEAN, TEXT
) TO authenticated, service_role;

-- ==============================================================================
-- 11. SECURE CANCELLATION RPC (open -> cancelled, or open -> expired if past deadline)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.cancel_blood_request(p_request_id UUID)
RETURNS TABLE (
  request_id UUID,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_caller_id UUID;
  v_caller_role TEXT;
  v_caller_active BOOLEAN;
  v_req public.blood_requests%ROWTYPE;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active
  INTO v_caller_role, v_caller_active
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF v_caller_role IS NULL OR v_caller_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM public.blood_requests br
  WHERE br.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Emergency request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_req.requester_id != v_caller_id AND v_caller_role != 'admin' THEN
    RAISE EXCEPTION 'Access Denied: Only the request owner or active administrator may cancel this request.'
      USING ERRCODE = '42501';
  END IF;

  IF v_req.status != 'open' THEN
    RAISE EXCEPTION 'Only open requests can be cancelled (current status: %).', v_req.status
      USING ERRCODE = '22023';
  END IF;

  -- Retire unread active alerts and any pending donor responses cleanly
  UPDATE public.notifications
  SET is_read = true
  WHERE request_id = v_req.id
    AND type IN ('emergency_alert', 'stage_expansion')
    AND is_read = false;

  IF v_req.deadline <= now() THEN
    UPDATE public.blood_requests
    SET status = 'expired', updated_at = now()
    WHERE id = v_req.id;

    INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
    SELECT
      d.profile_id,
      v_req.id,
      0,
      format('Emergency Request Expired (%s)', v_req.blood_group),
      format('The %s blood request at %s has expired.', v_req.blood_group, regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')),
      'request_expired',
      '/dashboard/donor'
    FROM public.donor_responses dr
    JOIN public.donors d ON d.id = dr.donor_id
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE dr.request_id = v_req.id
      AND d.profile_id IS NOT NULL
      AND p.is_active = true
      AND d.is_test = v_req.is_test
      AND p.is_test = v_req.is_test
    ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING;

    RETURN QUERY SELECT v_req.id, 'expired'::text;
    RETURN;
  END IF;

  UPDATE public.blood_requests
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_req.id;

  INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
  SELECT
    d.profile_id,
    v_req.id,
    0,
    format('Emergency Request Cancelled (%s)', v_req.blood_group),
    format('The %s blood request at %s has been cancelled by the requester.', v_req.blood_group, regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')),
    'system',
    '/dashboard/donor'
  FROM public.donor_responses dr
  JOIN public.donors d ON d.id = dr.donor_id
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE dr.request_id = v_req.id
    AND d.profile_id IS NOT NULL
    AND p.is_active = true
    AND d.is_test = v_req.is_test
    AND p.is_test = v_req.is_test
  ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING;

  RETURN QUERY SELECT v_req.id, 'cancelled'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_blood_request(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_blood_request(UUID) TO authenticated, service_role;

-- ==============================================================================
-- 12. PRIVACY-HARDENED search_donors() & TEST-ISOLATED get_platform_statistics()
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.search_donors(
  p_lat double precision,
  p_lng double precision,
  p_radius_km integer DEFAULT 5,
  p_blood_group text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  label text,
  blood_group text,
  is_available boolean,
  distance_km numeric,
  is_demo boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_search_point extensions.geography;
BEGIN
  IF p_radius_km NOT IN (3, 5, 10) THEN
    RAISE EXCEPTION 'Invalid radius: %. Only 3, 5, or 10 km are supported.', p_radius_km;
  END IF;

  IF p_lat < 20.0 OR p_lat > 27.0 OR p_lng < 88.0 OR p_lng > 93.0 THEN
    RAISE EXCEPTION 'Search coordinates are outside Bangladesh boundaries.';
  END IF;

  v_search_point := extensions.ST_SetSRID(extensions.ST_MakePoint(p_lng, p_lat), 4326)::extensions.geography;

  -- Returns ephemeral per-query UUIDs, neutral "Registered Donor" / "Demo Donor" labels,
  -- coarse 0.5 km bands (>= 0.5 km), and intra-band random ordering to prevent trilateration.
  RETURN QUERY
  WITH matched AS (
    SELECT
      d.blood_group::text AS donor_blood_group,
      d.is_available AS donor_available,
      GREATEST(
        0.5,
        round((extensions.ST_Distance(d.location, v_search_point) / 500.0)::numeric) * 0.5
      )::numeric AS bucket_distance_km,
      COALESCE(d.is_demo, false) AS donor_is_demo,
      floor(extensions.ST_Distance(d.location, v_search_point) / 500.0) AS distance_band,
      extensions.gen_random_uuid() AS sort_jitter
    FROM public.donors d
    LEFT JOIN public.profiles p ON p.id = d.profile_id
    WHERE
      d.location IS NOT NULL
      AND d.is_available = true
      AND d.is_test = false
      AND (d.profile_id IS NULL OR (p.is_active = true AND p.role = 'donor' AND p.is_test = false))
      AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at <= now())
      AND (p_blood_group IS NULL OR p_blood_group = 'All' OR d.blood_group = p_blood_group)
      AND extensions.ST_DWithin(d.location, v_search_point, p_radius_km * 1000)
    ORDER BY distance_band ASC, sort_jitter ASC
    LIMIT 50
  )
  SELECT
    extensions.gen_random_uuid() AS id,
    (
      CASE
        WHEN m.donor_is_demo THEN 'Demo Donor #'
        ELSE 'Registered Donor #'
      END || lpad((row_number() OVER (ORDER BY m.distance_band ASC, m.sort_jitter ASC))::text, 2, '0')
    )::text AS label,
    m.donor_blood_group AS blood_group,
    m.donor_available AS is_available,
    m.bucket_distance_km AS distance_km,
    m.donor_is_demo AS is_demo
  FROM matched m;
END;
$$;

REVOKE ALL ON FUNCTION public.search_donors(double precision, double precision, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_donors(double precision, double precision, integer, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_platform_statistics()
RETURNS TABLE (
  total_donors bigint,
  real_donors bigint,
  demo_donors bigint,
  active_requests bigint,
  completed_donations bigint,
  has_demo_data boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    (SELECT count(*) FROM public.donors WHERE is_test = false)::bigint AS total_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = false AND is_test = false)::bigint AS real_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = true AND is_test = false)::bigint AS demo_donors,
    (SELECT count(*) FROM public.blood_requests WHERE status = 'open' AND is_test = false AND deadline > now())::bigint AS active_requests,
    (SELECT count(*) FROM public.donation_history WHERE is_test = false)::bigint AS completed_donations,
    EXISTS (SELECT 1 FROM public.donors WHERE is_demo = true AND is_test = false) AS has_demo_data;
$$;

REVOKE ALL ON FUNCTION public.get_platform_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_statistics() TO anon, authenticated, service_role;

COMMIT;

-- 20261217000001_cascading_search_phase7.sql
-- Migration: 20261217000001_cascading_search_phase7.sql
-- Description: Phase 07 Stage A.1 Automated Cascading Search (3 km -> 5 km -> 10 km),
--              adaptive/configurable stage timing, anti-starvation retry backoff,
--              cross-stage notification deduplication, SECURITY DEFINER pg_temp hardening,
--              automatic expiration, hardened scheduler worker, and execution logging.

BEGIN;

-- ==============================================================================
-- 1. PRE-FLIGHT SAFETY CHECKS (Fail cleanly on unexpected prerequisites/duplicates)
-- ==============================================================================
DO $$
DECLARE
  v_dup_alert_count BIGINT := 0;
  v_bad_request_count BIGINT := 0;
BEGIN
  IF to_regclass('public.blood_requests') IS NULL
     OR to_regclass('public.donors') IS NULL
     OR to_regclass('public.donor_responses') IS NULL
     OR to_regclass('public.notifications') IS NULL
     OR to_regclass('public.system_settings') IS NULL
     OR to_regclass('internal.trusted_rpc_context') IS NULL THEN
    RAISE EXCEPTION 'Phase 06 prerequisites missing. Run Phase 06 migration before Phase 07.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.has_schema_privilege('public', 'public', 'CREATE')
     OR pg_catalog.has_schema_privilege('anon', 'public', 'CREATE')
     OR pg_catalog.has_schema_privilege('authenticated', 'public', 'CREATE')
     OR pg_catalog.has_schema_privilege('public', 'extensions', 'CREATE')
     OR pg_catalog.has_schema_privilege('anon', 'extensions', 'CREATE')
     OR pg_catalog.has_schema_privilege('authenticated', 'extensions', 'CREATE')
     OR pg_catalog.has_schema_privilege('public', 'internal', 'USAGE')
     OR pg_catalog.has_schema_privilege('anon', 'internal', 'USAGE')
     OR pg_catalog.has_schema_privilege('authenticated', 'internal', 'USAGE') THEN
    RAISE EXCEPTION 'Unsafe schema privileges detected for PUBLIC, anon, or authenticated.'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_dup_alert_count
  FROM (
    SELECT user_id, request_id
    FROM public.notifications
    WHERE request_id IS NOT NULL
      AND type IN ('emergency_alert', 'stage_expansion')
    GROUP BY user_id, request_id
    HAVING count(*) > 1
  ) dups;

  IF v_dup_alert_count > 0 THEN
    RAISE EXCEPTION 'Cannot create cross-stage emergency alert uniqueness index: % duplicate (user_id, request_id) pairs already exist.', v_dup_alert_count
      USING ERRCODE = '23505';
  END IF;

  SELECT count(*) INTO v_bad_request_count
  FROM public.blood_requests br
  WHERE br.status = 'open'
    AND (
      br.current_stage NOT IN (1, 2, 3)
      OR (br.current_stage = 1 AND br.current_radius_km <> 3.0)
      OR (br.current_stage = 2 AND br.current_radius_km <> 5.0)
      OR (br.current_stage = 3 AND br.current_radius_km <> 10.0)
    );

  IF v_bad_request_count > 0 THEN
    RAISE EXCEPTION 'Cannot enable Phase 07 stage invariants: % open blood_requests have invalid stage/radius pairs.', v_bad_request_count
      USING ERRCODE = '22023';
  END IF;
END;
$$;

-- ==============================================================================
-- 2. SCHEMA ENHANCEMENTS, INDEXES, RETRY FIELDS & CROSS-STAGE DEDUP
-- ==============================================================================
ALTER TABLE public.blood_requests
  ADD COLUMN IF NOT EXISTS next_escalation_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_expanded_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS escalation_retry_after TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS escalation_failure_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS expiry_retry_after TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS expiry_failure_count INT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.blood_requests'::regclass
      AND conname = 'check_escalation_failure_count_nonneg'
  ) THEN
    ALTER TABLE public.blood_requests
      ADD CONSTRAINT check_escalation_failure_count_nonneg CHECK (escalation_failure_count >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.blood_requests'::regclass
      AND conname = 'check_expiry_failure_count_nonneg'
  ) THEN
    ALTER TABLE public.blood_requests
      ADD CONSTRAINT check_expiry_failure_count_nonneg CHECK (expiry_failure_count >= 0);
  END IF;
END;
$$;

-- Safely initialize next_escalation_at only for pre-existing open Stage 1/2 rows
UPDATE public.blood_requests br
SET next_escalation_at = CASE
  WHEN br.stage_started_at + pg_catalog.make_interval(secs => br.stage_duration_seconds) < br.deadline
    THEN br.stage_started_at + pg_catalog.make_interval(secs => br.stage_duration_seconds)
  ELSE NULL
END
WHERE br.status = 'open'
  AND br.current_stage IN (1, 2)
  AND br.next_escalation_at IS NULL
  AND br.last_expanded_at IS NULL;

-- Clear scheduling/retry state on terminal or Stage 3 rows
UPDATE public.blood_requests br
SET next_escalation_at = CASE WHEN br.status <> 'open' OR br.current_stage >= 3 THEN NULL ELSE br.next_escalation_at END,
    escalation_retry_after = CASE WHEN br.status <> 'open' OR br.current_stage >= 3 THEN NULL ELSE br.escalation_retry_after END,
    escalation_failure_count = CASE WHEN br.status <> 'open' OR br.current_stage >= 3 THEN 0 ELSE br.escalation_failure_count END,
    expiry_retry_after = CASE WHEN br.status <> 'open' THEN NULL ELSE br.expiry_retry_after END,
    expiry_failure_count = CASE WHEN br.status <> 'open' THEN 0 ELSE br.expiry_failure_count END
WHERE br.status <> 'open' OR br.current_stage >= 3;

DROP INDEX IF EXISTS public.idx_blood_requests_due_escalation;
CREATE INDEX IF NOT EXISTS idx_blood_requests_due_escalation
  ON public.blood_requests (next_escalation_at, escalation_retry_after, escalation_failure_count)
  WHERE status = 'open' AND current_stage IN (1, 2) AND next_escalation_at IS NOT NULL;

DROP INDEX IF EXISTS public.idx_blood_requests_due_expiry;
CREATE INDEX IF NOT EXISTS idx_blood_requests_due_expiry
  ON public.blood_requests (deadline, expiry_retry_after, expiry_failure_count)
  WHERE status = 'open';

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_donor_emergency_once
  ON public.notifications (user_id, request_id)
  WHERE request_id IS NOT NULL
    AND type IN ('emergency_alert', 'stage_expansion');

-- ==============================================================================
-- 3. SCHEDULER MONITORING LOGS (Zero PII; 30-day retention design)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.scheduler_logs (
  id UUID PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  job_name TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'completed_with_errors', 'skipped_locked', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  duration_ms INT NOT NULL CHECK (duration_ms >= 0),
  batch_limit INT NOT NULL CHECK (batch_limit > 0),
  expired_count INT NOT NULL DEFAULT 0 CHECK (expired_count >= 0),
  escalated_count INT NOT NULL DEFAULT 0 CHECK (escalated_count >= 0),
  failed_count INT NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  matched_donors_count INT NOT NULL DEFAULT 0 CHECK (matched_donors_count >= 0),
  notifications_sent INT NOT NULL DEFAULT 0 CHECK (notifications_sent >= 0),
  error_summary TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduler_logs_started_at
  ON public.scheduler_logs (started_at DESC);

ALTER TABLE public.scheduler_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.scheduler_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.scheduler_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.scheduler_logs TO service_role;

DROP POLICY IF EXISTS "scheduler_logs_select_admin" ON public.scheduler_logs;
CREATE POLICY "scheduler_logs_select_admin" ON public.scheduler_logs
  FOR SELECT TO authenticated
  USING (public.is_admin());

COMMENT ON TABLE public.scheduler_logs IS
  'Non-PII monitoring audit trail for cascading search & expiration sweeps. Retention policy: logs older than 30 days are pruned on successful sweep runs.';

-- ==============================================================================
-- 4. SYSTEM SETTINGS VALIDATION & APPROVED CONFIGURABLE TIMING DEFAULTS
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.protect_system_settings_values()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_stage1 INT;
  v_stage2 INT;
  v_min_stage INT;
  v_short_thresh INT;
  v_demo_sec INT;
  v_cooldown_days INT;
BEGIN
  IF NEW.value IS NULL OR jsonb_typeof(NEW.value) <> 'object' THEN
    RAISE EXCEPTION 'System setting value for % must be a JSON object.', NEW.key
      USING ERRCODE = '22023';
  END IF;

  IF NEW.key = 'stage_durations' THEN
    IF NOT (NEW.value ? 'stage1_sec' AND NEW.value ? 'stage2_sec') THEN
      RAISE EXCEPTION 'stage_durations must define numeric stage1_sec and stage2_sec.'
        USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_stage1 := (NEW.value->>'stage1_sec')::int;
      v_stage2 := (NEW.value->>'stage2_sec')::int;
      v_min_stage := COALESCE((NEW.value->>'min_stage_sec')::int, 60);
      v_short_thresh := COALESCE((NEW.value->>'short_deadline_threshold_sec')::int, 3600);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'stage_durations timing fields must be valid integers.'
        USING ERRCODE = '22023';
    END;

    IF v_stage1 < 60 OR v_stage1 > 86400 OR v_stage2 < 60 OR v_stage2 > 86400 THEN
      RAISE EXCEPTION 'stage1_sec and stage2_sec must be between 60 and 86400 seconds.'
        USING ERRCODE = '22023';
    END IF;
    IF v_min_stage < 30 OR v_min_stage > 3600 THEN
      RAISE EXCEPTION 'min_stage_sec must be between 30 and 3600 seconds.'
        USING ERRCODE = '22023';
    END IF;
    IF v_short_thresh < 900 OR v_short_thresh > 14400 THEN
      RAISE EXCEPTION 'short_deadline_threshold_sec must be between 900 and 14400 seconds.'
        USING ERRCODE = '22023';
    END IF;
    IF (NEW.value ? 'adaptive_short_deadlines')
       AND jsonb_typeof(NEW.value->'adaptive_short_deadlines') <> 'boolean' THEN
      RAISE EXCEPTION 'adaptive_short_deadlines must be a boolean.'
        USING ERRCODE = '22023';
    END IF;

  ELSIF NEW.key = 'demo_mode' THEN
    IF (NEW.value ? 'enabled') AND jsonb_typeof(NEW.value->'enabled') <> 'boolean' THEN
      RAISE EXCEPTION 'demo_mode.enabled must be a boolean.' USING ERRCODE = '22023';
    END IF;
    IF NEW.value ? 'stage_duration_sec' THEN
      BEGIN
        v_demo_sec := (NEW.value->>'stage_duration_sec')::int;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'demo_mode.stage_duration_sec must be a valid integer.' USING ERRCODE = '22023';
      END;
      IF v_demo_sec < 10 OR v_demo_sec > 600 THEN
        RAISE EXCEPTION 'demo_mode.stage_duration_sec must be between 10 and 600 seconds.' USING ERRCODE = '22023';
      END IF;
    END IF;

  ELSIF NEW.key = 'cooldown_policy' THEN
    IF NEW.value ? 'cooldown_days' THEN
      BEGIN
        v_cooldown_days := (NEW.value->>'cooldown_days')::int;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'cooldown_policy.cooldown_days must be a valid integer.' USING ERRCODE = '22023';
      END;
      IF v_cooldown_days < 1 OR v_cooldown_days > 365 THEN
        RAISE EXCEPTION 'cooldown_policy.cooldown_days must be between 1 and 365 days.' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_system_settings_values() FROM PUBLIC;

DROP TRIGGER IF EXISTS trigger_protect_system_settings_values ON public.system_settings;
CREATE TRIGGER trigger_protect_system_settings_values
  BEFORE INSERT OR UPDATE ON public.system_settings
  FOR EACH ROW EXECUTE FUNCTION public.protect_system_settings_values();

INSERT INTO public.system_settings (key, value, description)
VALUES (
  'stage_durations',
  '{"stage1_sec": 300, "stage2_sec": 600, "min_stage_sec": 60, "adaptive_short_deadlines": true, "short_deadline_threshold_sec": 3600}'::jsonb,
  'Configurable engineering stage defaults (300s Stage 1, 600s Stage 2) with proportional scaling for short deadlines'
)
ON CONFLICT (key) DO UPDATE
SET
  value = CASE
    WHEN (public.system_settings.value->>'stage1_sec') = '600'
     AND (public.system_settings.value->>'stage2_sec') = '600'
     AND NOT (public.system_settings.value ? 'adaptive_short_deadlines')
    THEN jsonb_build_object(
      'stage1_sec', 300,
      'stage2_sec', 600,
      'min_stage_sec', 60,
      'adaptive_short_deadlines', true,
      'short_deadline_threshold_sec', 3600
    )
    ELSE jsonb_build_object(
      'min_stage_sec', 60,
      'adaptive_short_deadlines', true,
      'short_deadline_threshold_sec', 3600
    ) || public.system_settings.value
  END,
  description = 'Configurable engineering stage defaults (300s Stage 1, 600s Stage 2) with proportional scaling for short deadlines',
  updated_at = now();

-- ==============================================================================
-- 5. HARDENED INHERITED & PHASE 07 SECURITY DEFINER FUNCTIONS (pg_temp ALWAYS LAST)
-- ==============================================================================
ALTER FUNCTION public.handle_new_user() SET search_path = public, pg_temp;
ALTER FUNCTION public.current_user_role() SET search_path = public, pg_temp;
ALTER FUNCTION public.is_admin() SET search_path = public, pg_temp;
ALTER FUNCTION public.get_accepted_donor_contact(UUID, UUID) SET search_path = public, pg_temp;
ALTER FUNCTION public.protect_profile_fields() SET search_path = public, internal, pg_temp;
ALTER FUNCTION public.sync_profile_is_test_to_donor() SET search_path = public, pg_temp;
ALTER FUNCTION public.protect_donor_fields() SET search_path = public, internal, pg_temp;
ALTER FUNCTION public.protect_donation_history_fields() SET search_path = public, pg_temp;
ALTER FUNCTION public.complete_donor_onboarding(
  TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, BOOLEAN, DATE, BOOLEAN
) SET search_path = public, extensions, internal, pg_temp;
ALTER FUNCTION public.search_donors(DOUBLE PRECISION, DOUBLE PRECISION, INTEGER, TEXT)
  SET search_path = public, extensions, pg_temp;

CREATE OR REPLACE FUNCTION public.protect_blood_request_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, internal, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now TIMESTAMPTZ;
  v_in_cascade_ctx BOOLEAN := false;
  v_in_cancel_ctx BOOLEAN := false;
BEGIN
  v_now := pg_catalog.clock_timestamp();

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' THEN
      RAISE EXCEPTION 'New emergency requests must start with status open.'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.current_stage <> 1 OR NEW.current_radius_km <> 3.0 THEN
      RAISE EXCEPTION 'New emergency requests must initialize at Stage 1 (3.0 km).'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.deadline <= v_now OR NEW.needed_by <= v_now THEN
      RAISE EXCEPTION 'Emergency request deadline must be strictly in the future.'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.next_escalation_at IS NOT NULL AND NEW.next_escalation_at <= NEW.stage_started_at THEN
      RAISE EXCEPTION 'Scheduled next escalation must occur after stage_started_at.'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.escalation_retry_after IS NOT NULL
       OR COALESCE(NEW.escalation_failure_count, 0) <> 0
       OR NEW.expiry_retry_after IS NOT NULL
       OR COALESCE(NEW.expiry_failure_count, 0) <> 0 THEN
      RAISE EXCEPTION 'New emergency requests cannot initialize with scheduler retry metadata.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
       OR NEW.patient_name IS DISTINCT FROM OLD.patient_name
       OR NEW.contact_number IS DISTINCT FROM OLD.contact_number
       OR NEW.blood_group IS DISTINCT FROM OLD.blood_group
       OR NEW.units_needed IS DISTINCT FROM OLD.units_needed
       OR NEW.hospital_name IS DISTINCT FROM OLD.hospital_name
       OR NEW.location IS DISTINCT FROM OLD.location
       OR NEW.address_text IS DISTINCT FROM OLD.address_text
       OR NEW.needed_by IS DISTINCT FROM OLD.needed_by
       OR NEW.deadline IS DISTINCT FROM OLD.deadline
       OR NEW.single_donor IS DISTINCT FROM OLD.single_donor
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access Denied: Immutable emergency request attributes cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    v_in_cascade_ctx := EXISTS (
      SELECT 1 FROM internal.trusted_rpc_context tc
      WHERE tc.txid = pg_catalog.txid_current()
        AND tc.op = 'process_emergency_cascades'
    );
    v_in_cancel_ctx := EXISTS (
      SELECT 1 FROM internal.trusted_rpc_context tc
      WHERE tc.txid = pg_catalog.txid_current()
        AND tc.op = 'cancel_blood_request'
    );

    -- Enforce stage-to-radius mapping invariant on every update
    IF NEW.current_stage NOT IN (1, 2, 3)
       OR (NEW.current_stage = 1 AND NEW.current_radius_km <> 3.0)
       OR (NEW.current_stage = 2 AND NEW.current_radius_km <> 5.0)
       OR (NEW.current_stage = 3 AND NEW.current_radius_km <> 10.0) THEN
      RAISE EXCEPTION 'Invalid search stage (%) or radius (% km) pairing.', NEW.current_stage, NEW.current_radius_km
        USING ERRCODE = '22023';
    END IF;

    -- Prevent manual retry metadata manipulation outside trusted scheduler/cancel contexts
    IF (NEW.escalation_retry_after IS DISTINCT FROM OLD.escalation_retry_after
        OR NEW.escalation_failure_count IS DISTINCT FROM OLD.escalation_failure_count
        OR NEW.expiry_retry_after IS DISTINCT FROM OLD.expiry_retry_after
        OR NEW.expiry_failure_count IS DISTINCT FROM OLD.expiry_failure_count)
       AND NOT (v_in_cascade_ctx OR v_in_cancel_ctx) THEN
      RAISE EXCEPTION 'Access Denied: Scheduler retry backoff metadata cannot be modified manually.'
        USING ERRCODE = '42501';
    END IF;

    -- Retry backoff timestamps must never exceed the emergency deadline
    IF NEW.escalation_retry_after IS NOT NULL AND NEW.escalation_retry_after > OLD.deadline THEN
      NEW.escalation_retry_after := OLD.deadline;
    END IF;
    IF NEW.expiry_retry_after IS NOT NULL AND NEW.expiry_retry_after <= OLD.deadline THEN
      RAISE EXCEPTION 'Expiry retry timestamp must follow request deadline.'
        USING ERRCODE = '22023';
    END IF;

    -- Prevent manual stage, radius, or timing tampering outside trusted internal workflow
    IF (NEW.current_stage IS DISTINCT FROM OLD.current_stage
        OR NEW.current_radius_km IS DISTINCT FROM OLD.current_radius_km
        OR NEW.stage_duration_seconds IS DISTINCT FROM OLD.stage_duration_seconds
        OR NEW.stage_started_at IS DISTINCT FROM OLD.stage_started_at
        OR NEW.last_expanded_at IS DISTINCT FROM OLD.last_expanded_at
        OR (NEW.next_escalation_at IS DISTINCT FROM OLD.next_escalation_at AND NEW.next_escalation_at IS NOT NULL))
       AND NOT v_in_cascade_ctx THEN
      RAISE EXCEPTION 'Access Denied: Search stage, radius, and escalation timestamps are managed exclusively by automated cascading.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.current_stage < OLD.current_stage THEN
      RAISE EXCEPTION 'Invalid backward stage transition: % -> %', OLD.current_stage, NEW.current_stage
        USING ERRCODE = '22023';
    END IF;

    IF NEW.current_stage IS DISTINCT FROM OLD.current_stage THEN
      IF OLD.status <> 'open' OR NEW.status <> 'open' THEN
        RAISE EXCEPTION 'Closed or locked emergency requests cannot change matching stage.'
          USING ERRCODE = '22023';
      END IF;
      IF OLD.deadline <= v_now THEN
        RAISE EXCEPTION 'Expired emergency requests cannot be expanded to later stages.'
          USING ERRCODE = '22023';
      END IF;
      IF NOT (
        (OLD.current_stage = 1 AND NEW.current_stage = 2 AND NEW.current_radius_km = 5.0)
        OR (OLD.current_stage = 2 AND NEW.current_stage = 3 AND NEW.current_radius_km = 10.0)
      ) THEN
        RAISE EXCEPTION 'Invalid stage escalation transition: % (% km) -> % (% km)',
          OLD.current_stage, OLD.current_radius_km, NEW.current_stage, NEW.current_radius_km
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'open' AND NEW.status IN ('locked', 'cancelled', 'expired') THEN
        IF NEW.status = 'locked' AND OLD.deadline <= v_now THEN
          RAISE EXCEPTION 'Emergency request deadline has already passed and cannot be accepted.'
            USING ERRCODE = '22023';
        END IF;
        IF NEW.status = 'expired' AND OLD.deadline > v_now THEN
          RAISE EXCEPTION 'Emergency request cannot transition to expired before its deadline.'
            USING ERRCODE = '22023';
        END IF;
        IF NEW.status = 'expired' AND NOT (v_in_cascade_ctx OR v_in_cancel_ctx) THEN
          RAISE EXCEPTION 'Access Denied: Direct manual expiration outside lifecycle RPCs is prohibited.'
            USING ERRCODE = '42501';
        END IF;
      ELSIF OLD.status = 'locked' AND NEW.status = 'completed' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'Invalid emergency request status transition: % -> %', OLD.status, NEW.status
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- Clear scheduling & escalation retry state when terminal or Stage 3
    IF NEW.status <> 'open' OR NEW.current_stage >= 3 THEN
      NEW.next_escalation_at := NULL;
      NEW.escalation_retry_after := NULL;
      NEW.escalation_failure_count := 0;
    END IF;
    IF NEW.status <> 'open' THEN
      NEW.expiry_retry_after := NULL;
      NEW.expiry_failure_count := 0;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_blood_request_lifecycle() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.protect_donor_responses()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now TIMESTAMPTZ;
  v_req_status TEXT;
  v_req_deadline TIMESTAMPTZ;
  v_req_is_test BOOLEAN;
  v_donor_available BOOLEAN;
  v_donor_cooldown TIMESTAMPTZ;
  v_donor_is_demo BOOLEAN;
  v_donor_is_test BOOLEAN;
  v_donor_active BOOLEAN;
  v_profile_role TEXT;
  v_profile_is_test BOOLEAN;
BEGIN
  v_now := pg_catalog.clock_timestamp();

  SELECT br.status, br.deadline, br.is_test
  INTO v_req_status, v_req_deadline, v_req_is_test
  FROM public.blood_requests br
  WHERE br.id = NEW.request_id;

  IF v_req_status IS NULL THEN
    RAISE EXCEPTION 'Referenced emergency request does not exist.' USING ERRCODE = '23503';
  END IF;

  SELECT d.is_available, d.cooldown_ends_at, d.is_demo, d.is_test, p.is_active, p.role, p.is_test
  INTO v_donor_available, v_donor_cooldown, v_donor_is_demo, v_donor_is_test, v_donor_active, v_profile_role, v_profile_is_test
  FROM public.donors d
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE d.id = NEW.donor_id;

  IF TG_OP = 'INSERT' THEN
    IF v_req_status <> 'open' OR v_req_deadline <= v_now THEN
      RAISE EXCEPTION 'Donor responses cannot be created for inactive or expired emergency requests.'
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'New matched donor responses must initialize with pending status.'
        USING ERRCODE = '22023';
    END IF;

    IF v_donor_available IS NOT TRUE
       OR v_donor_active IS NOT TRUE
       OR v_profile_role <> 'donor'
       OR v_donor_is_demo = true
       OR v_donor_is_test IS DISTINCT FROM v_req_is_test
       OR v_profile_is_test IS DISTINCT FROM v_req_is_test
       OR (v_donor_cooldown IS NOT NULL AND v_donor_cooldown > v_now) THEN
      RAISE EXCEPTION 'Donor is ineligible or isolated from this emergency request.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.donor_id IS DISTINCT FROM OLD.donor_id THEN
      RAISE EXCEPTION 'Access Denied: Donor response identity keys cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
        IF v_req_status <> 'open' OR v_req_deadline <= v_now THEN
          RAISE EXCEPTION 'Cannot accept an inactive or expired emergency request.'
            USING ERRCODE = '22023';
        END IF;

        IF v_donor_available IS NOT TRUE
           OR v_donor_active IS NOT TRUE
           OR v_profile_role <> 'donor'
           OR v_donor_is_demo = true
           OR v_donor_is_test IS DISTINCT FROM v_req_is_test
           OR v_profile_is_test IS DISTINCT FROM v_req_is_test
           OR (v_donor_cooldown IS NOT NULL AND v_donor_cooldown > v_now) THEN
          RAISE EXCEPTION 'Donor is not eligible to accept this emergency request.'
            USING ERRCODE = '42501';
        END IF;
      ELSIF OLD.status = 'pending' AND NEW.status = 'declined' THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'Invalid donor response status transition: % -> %', OLD.status, NEW.status
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_donor_responses() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.protect_notifications_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now TIMESTAMPTZ;
  v_user_is_test BOOLEAN;
  v_req_is_test BOOLEAN;
  v_req_status TEXT;
  v_req_deadline TIMESTAMPTZ;
BEGIN
  v_now := pg_catalog.clock_timestamp();

  IF NEW.request_id IS NOT NULL THEN
    SELECT p.is_test INTO v_user_is_test FROM public.profiles p WHERE p.id = NEW.user_id;
    SELECT br.is_test, br.status, br.deadline
    INTO v_req_is_test, v_req_status, v_req_deadline
    FROM public.blood_requests br
    WHERE br.id = NEW.request_id;

    IF v_user_is_test IS NULL OR v_req_is_test IS NULL THEN
      RAISE EXCEPTION 'Invalid user or request reference for notification.' USING ERRCODE = '23503';
    END IF;

    IF v_user_is_test IS DISTINCT FROM v_req_is_test THEN
      RAISE EXCEPTION 'Cross-environment notification delivery is prohibited.' USING ERRCODE = '42501';
    END IF;

    IF NEW.type IN ('emergency_alert', 'stage_expansion')
       AND (v_req_status <> 'open' OR v_req_deadline <= v_now) THEN
      RAISE EXCEPTION 'Active emergency notifications cannot be created for inactive or expired requests.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_notifications_integrity() FROM PUBLIC;

-- ==============================================================================
-- 6. CONFIGURABLE & ADAPTIVE STAGE TIMING HELPER
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.compute_stage_duration_sec(
  p_stage INT,
  p_total_window_sec DOUBLE PRECISION,
  p_is_test BOOLEAN
)
RETURNS INT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_stage_durations JSONB;
  v_demo_mode JSONB;
  v_configured_sec INT;
  v_min_stage_sec INT := 60;
  v_adaptive BOOLEAN := true;
  v_short_thresh INT := 3600;
  v_ratio NUMERIC := 0.25;
  v_demo_sec INT := 30;
BEGIN
  IF p_stage NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Escalation stage duration is defined only for stages 1 and 2.'
      USING ERRCODE = '22023';
  END IF;

  SELECT value INTO v_stage_durations FROM public.system_settings WHERE key = 'stage_durations';

  IF p_is_test THEN
    SELECT value INTO v_demo_mode FROM public.system_settings WHERE key = 'demo_mode';
    IF COALESCE((v_demo_mode->>'enabled')::boolean, false) THEN
      v_demo_sec := GREATEST(10, LEAST(600, COALESCE((v_demo_mode->>'stage_duration_sec')::int, 30)));
      RETURN v_demo_sec;
    END IF;
  END IF;

  v_min_stage_sec := GREATEST(30, LEAST(3600, COALESCE((v_stage_durations->>'min_stage_sec')::int, 60)));
  v_adaptive := COALESCE((v_stage_durations->>'adaptive_short_deadlines')::boolean, true);
  v_short_thresh := GREATEST(900, LEAST(14400, COALESCE((v_stage_durations->>'short_deadline_threshold_sec')::int, 3600)));

  IF p_stage = 1 THEN
    v_configured_sec := GREATEST(60, LEAST(86400, COALESCE((v_stage_durations->>'stage1_sec')::int, 300)));
    v_ratio := 0.25;
  ELSE
    v_configured_sec := GREATEST(60, LEAST(86400, COALESCE((v_stage_durations->>'stage2_sec')::int, 600)));
    v_ratio := 0.30;
  END IF;

  IF v_adaptive AND p_total_window_sec > 0 AND p_total_window_sec <= v_short_thresh THEN
    RETURN GREATEST(
      v_min_stage_sec,
      LEAST(v_configured_sec, floor(p_total_window_sec * v_ratio)::int)
    );
  END IF;

  RETURN v_configured_sec;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_stage_duration_sec(INT, DOUBLE PRECISION, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_stage_duration_sec(INT, DOUBLE PRECISION, BOOLEAN) TO service_role;

-- ==============================================================================
-- 7. UPDATE create_emergency_request() (pg_temp LAST + next_escalation_at)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.create_emergency_request(
  p_patient_name TEXT,
  p_contact_number TEXT,
  p_blood_group TEXT,
  p_units_needed INT,
  p_hospital_name TEXT,
  p_address_text TEXT,
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_idempotency_key UUID,
  p_deadline_hours NUMERIC DEFAULT 4,
  p_single_donor BOOLEAN DEFAULT true,
  p_notes TEXT DEFAULT NULL
)
RETURNS TABLE (
  request_id UUID,
  status TEXT,
  current_stage INT,
  current_radius_km NUMERIC,
  deadline TIMESTAMPTZ,
  matched_donors_count INT,
  is_test BOOLEAN,
  is_duplicate BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_requester_id UUID;
  v_requester_role TEXT;
  v_requester_active BOOLEAN;
  v_requester_is_test BOOLEAN;
  v_patient_name TEXT;
  v_contact_number TEXT;
  v_blood_group TEXT;
  v_hospital_name TEXT;
  v_address_text TEXT;
  v_notes TEXT;
  v_single_donor BOOLEAN;
  v_now TIMESTAMPTZ;
  v_deadline TIMESTAMPTZ;
  v_total_window_sec DOUBLE PRECISION;
  v_stage_duration INT := 300;
  v_next_escalation_at TIMESTAMPTZ;
  v_location extensions.geography;
  v_compatible_groups TEXT[];
  v_payload_hash TEXT;
  v_existing RECORD;
  v_new_request_id UUID;
  v_matched_count INT := 0;
  v_notified_count INT := 0;
BEGIN
  v_requester_id := auth.uid();
  IF v_requester_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create an emergency blood request.'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active, p.is_test
  INTO v_requester_role, v_requester_active, v_requester_is_test
  FROM public.profiles p
  WHERE p.id = v_requester_id;

  IF v_requester_role IS NULL OR v_requester_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_requester_role <> 'requester' THEN
    RAISE EXCEPTION 'Only authorized requester accounts may broadcast emergency blood requests.'
      USING ERRCODE = '42501';
  END IF;

  v_requester_is_test := COALESCE(v_requester_is_test, false);

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'A valid idempotency key is required for emergency request submission.'
      USING ERRCODE = '22023';
  END IF;

  v_patient_name := trim(COALESCE(p_patient_name, ''));
  v_contact_number := trim(COALESCE(p_contact_number, ''));
  v_blood_group := trim(COALESCE(p_blood_group, ''));
  v_hospital_name := trim(COALESCE(p_hospital_name, ''));
  v_address_text := trim(COALESCE(p_address_text, ''));
  v_single_donor := COALESCE(p_single_donor, true);
  v_notes := NULLIF(trim(COALESCE(p_notes, '')), '');

  IF char_length(v_patient_name) < 2 OR char_length(v_patient_name) > 100 THEN
    RAISE EXCEPTION 'Patient name must be between 2 and 100 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_contact_number !~ '^01[3-9][0-9]{8}$' THEN
    RAISE EXCEPTION 'Contact number must be a valid 11-digit Bangladeshi mobile number.' USING ERRCODE = '22023';
  END IF;
  v_compatible_groups := public.get_compatible_donor_groups(v_blood_group);

  IF p_units_needed IS NULL OR p_units_needed < 1 OR p_units_needed > 10 THEN
    RAISE EXCEPTION 'Units needed must be between 1 and 10.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_hospital_name) < 2 OR char_length(v_hospital_name) > 150 THEN
    RAISE EXCEPTION 'Hospital name must be between 2 and 150 characters.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_address_text) < 3 OR char_length(v_address_text) > 250 THEN
    RAISE EXCEPTION 'Hospital address must be between 3 and 250 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_hospital_name ~ '01[3-9][0-9]{8}' OR v_address_text ~ '01[3-9][0-9]{8}' THEN
    RAISE EXCEPTION 'Please use the dedicated contact number field instead of placing phone numbers inside hospital or address text.'
      USING ERRCODE = '22023';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < 20.0 OR p_latitude > 27.0
     OR p_longitude < 88.0 OR p_longitude > 93.0 THEN
    RAISE EXCEPTION 'Hospital coordinates must be within Bangladesh boundaries.' USING ERRCODE = '22023';
  END IF;
  IF p_deadline_hours IS NULL OR p_deadline_hours < 0.25 OR p_deadline_hours > 72 THEN
    RAISE EXCEPTION 'Emergency deadline must be between 15 minutes (0.25 hours) and 72 hours.' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'Medical notes must not exceed 500 characters.' USING ERRCODE = '22023';
  END IF;

  v_payload_hash := encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'patient_name', lower(v_patient_name),
          'contact_number', v_contact_number,
          'blood_group', v_blood_group,
          'units_needed', p_units_needed,
          'hospital_name', lower(v_hospital_name),
          'address_text', lower(v_address_text),
          'latitude', round(p_latitude::numeric, 6),
          'longitude', round(p_longitude::numeric, 6),
          'deadline_hours', round(p_deadline_hours::numeric, 2),
          'single_donor', v_single_donor,
          'notes', COALESCE(v_notes, '')
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('create_emergency_request:' || v_requester_id::text));

  SELECT
    br.id,
    br.status,
    br.current_stage,
    br.current_radius_km,
    br.deadline,
    br.is_test,
    br.request_hash
  INTO v_existing
  FROM public.blood_requests br
  WHERE br.requester_id = v_requester_id
    AND br.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflict: submitted request details do not match original payload.'
        USING ERRCODE = '23505';
    END IF;

    SELECT count(*)::int INTO v_matched_count
    FROM public.donor_responses dr
    WHERE dr.request_id = v_existing.id;

    RETURN QUERY SELECT
      v_existing.id,
      v_existing.status,
      v_existing.current_stage,
      v_existing.current_radius_km,
      v_existing.deadline,
      v_matched_count,
      v_existing.is_test,
      true;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.blood_requests br
    WHERE br.requester_id = v_requester_id
      AND br.status = 'open'
      AND br.deadline > pg_catalog.clock_timestamp()
      AND br.blood_group = v_blood_group
      AND lower(trim(br.hospital_name)) = lower(v_hospital_name)
      AND lower(trim(br.patient_name)) = lower(v_patient_name)
      AND br.contact_number = v_contact_number
      AND br.created_at > pg_catalog.clock_timestamp() - interval '2 minutes'
  ) THEN
    RAISE EXCEPTION 'An active emergency request for patient % (%) at % was already submitted moments ago.', v_patient_name, v_blood_group, v_hospital_name
      USING ERRCODE = '23505';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_total_window_sec := round(p_deadline_hours * 3600)::double precision;
  v_deadline := v_now + pg_catalog.make_interval(secs => v_total_window_sec::int);
  v_stage_duration := public.compute_stage_duration_sec(1, v_total_window_sec, v_requester_is_test);
  v_next_escalation_at := CASE
    WHEN v_now + pg_catalog.make_interval(secs => v_stage_duration) < v_deadline
      THEN v_now + pg_catalog.make_interval(secs => v_stage_duration)
    ELSE NULL
  END;

  v_location := extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326)::extensions.geography;

  INSERT INTO public.blood_requests (
    requester_id,
    patient_name,
    contact_number,
    blood_group,
    units_needed,
    hospital_name,
    location,
    address_text,
    needed_by,
    deadline,
    current_stage,
    current_radius_km,
    stage_duration_seconds,
    stage_started_at,
    next_escalation_at,
    last_expanded_at,
    status,
    single_donor,
    notes,
    is_test,
    idempotency_key,
    request_hash,
    created_at,
    updated_at
  )
  VALUES (
    v_requester_id,
    v_patient_name,
    v_contact_number,
    v_blood_group,
    p_units_needed,
    v_hospital_name,
    v_location,
    v_address_text,
    v_deadline,
    v_deadline,
    1,
    3.0,
    v_stage_duration,
    v_now,
    v_next_escalation_at,
    NULL,
    'open',
    v_single_donor,
    v_notes,
    v_requester_is_test,
    p_idempotency_key,
    v_payload_hash,
    v_now,
    v_now
  )
  RETURNING id INTO v_new_request_id;

  WITH eligible_donors AS (
    SELECT d.id AS donor_id, d.profile_id
    FROM public.donors d
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE d.location IS NOT NULL
      AND d.is_available = true
      AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at <= v_now)
      AND d.blood_group = ANY(v_compatible_groups)
      AND d.is_demo = false
      AND d.is_test = v_requester_is_test
      AND d.profile_id IS NOT NULL
      AND d.profile_id <> v_requester_id
      AND p.is_active = true
      AND p.role = 'donor'
      AND p.is_test = v_requester_is_test
      AND extensions.ST_DWithin(d.location, v_location, 3000)
    ORDER BY extensions.ST_Distance(d.location, v_location) ASC
    LIMIT 50
  ),
  inserted_responses AS (
    INSERT INTO public.donor_responses (request_id, donor_id, status)
    SELECT v_new_request_id, ed.donor_id, 'pending'
    FROM eligible_donors ed
    ON CONFLICT ON CONSTRAINT uq_request_donor_response DO NOTHING
    RETURNING donor_id
  ),
  inserted_notifications AS (
    INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
    SELECT
      ed.profile_id,
      v_new_request_id,
      1,
      format(
        'Urgent %s Blood Needed (%s unit%s)',
        v_blood_group,
        p_units_needed,
        CASE WHEN p_units_needed > 1 THEN 's' ELSE '' END
      ),
      format(
        'Preliminary proximity match within 3 km at %s. On-site hospital screening and crossmatching are required before donation.',
        regexp_replace(v_hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')
      ),
      'emergency_alert',
      '/dashboard/donor'
    FROM inserted_responses ir
    JOIN eligible_donors ed ON ed.donor_id = ir.donor_id
    ON CONFLICT (user_id, request_id)
      WHERE request_id IS NOT NULL AND type IN ('emergency_alert', 'stage_expansion')
      DO NOTHING
    RETURNING id
  )
  SELECT
    (SELECT count(*)::int FROM inserted_responses),
    (SELECT count(*)::int FROM inserted_notifications)
  INTO v_matched_count, v_notified_count;

  RETURN QUERY SELECT
    v_new_request_id,
    'open'::text,
    1,
    3.0::numeric,
    v_deadline,
    v_matched_count,
    v_requester_is_test,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.create_emergency_request(
  TEXT, TEXT, TEXT, INT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, UUID, NUMERIC, BOOLEAN, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_emergency_request(
  TEXT, TEXT, TEXT, INT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, UUID, NUMERIC, BOOLEAN, TEXT
) TO authenticated, service_role;

-- ==============================================================================
-- 8. HARDEN cancel_blood_request() & get_donor_emergency_alerts() (pg_temp LAST)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.cancel_blood_request(p_request_id UUID)
RETURNS TABLE (
  request_id UUID,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, internal, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_caller_id UUID;
  v_caller_role TEXT;
  v_caller_active BOOLEAN;
  v_req public.blood_requests%ROWTYPE;
  v_now TIMESTAMPTZ;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active
  INTO v_caller_role, v_caller_active
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF v_caller_role IS NULL OR v_caller_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.' USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Valid request identifier is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req
  FROM public.blood_requests br
  WHERE br.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Emergency blood request not found.' USING ERRCODE = '22023';
  END IF;

  IF v_req.requester_id <> v_caller_id AND v_caller_role <> 'admin' THEN
    RAISE EXCEPTION 'Access Denied: Only the request owner or active administrator may cancel this request.'
      USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'open' THEN
    RAISE EXCEPTION 'Only open requests can be cancelled (current status: %).', v_req.status
      USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO internal.trusted_rpc_context (txid, op)
  VALUES (pg_catalog.txid_current(), 'cancel_blood_request')
  ON CONFLICT (txid) DO UPDATE SET op = EXCLUDED.op;

  UPDATE public.notifications
  SET is_read = true
  WHERE request_id = v_req.id
    AND type IN ('emergency_alert', 'stage_expansion')
    AND is_read = false;

  IF v_req.deadline <= v_now THEN
    UPDATE public.blood_requests
    SET status = 'expired',
        next_escalation_at = NULL,
        escalation_retry_after = NULL,
        escalation_failure_count = 0,
        expiry_retry_after = NULL,
        expiry_failure_count = 0,
        updated_at = v_now
    WHERE id = v_req.id;

    INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
    SELECT
      d.profile_id,
      v_req.id,
      0,
      format('Emergency Request Expired (%s)', v_req.blood_group),
      format('The %s blood request at %s has expired.', v_req.blood_group, regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')),
      'request_expired',
      '/dashboard/donor'
    FROM public.donor_responses dr
    JOIN public.donors d ON d.id = dr.donor_id
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE dr.request_id = v_req.id
      AND d.profile_id IS NOT NULL
      AND p.is_active = true
      AND d.is_test = v_req.is_test
      AND p.is_test = v_req.is_test
    ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING;

    DELETE FROM internal.trusted_rpc_context WHERE txid = pg_catalog.txid_current();
    RETURN QUERY SELECT v_req.id, 'expired'::text;
    RETURN;
  END IF;

  UPDATE public.blood_requests
  SET status = 'cancelled',
      next_escalation_at = NULL,
      escalation_retry_after = NULL,
      escalation_failure_count = 0,
      expiry_retry_after = NULL,
      expiry_failure_count = 0,
      updated_at = v_now
  WHERE id = v_req.id;

  INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
  SELECT
    d.profile_id,
    v_req.id,
    0,
    format('Emergency Request Cancelled (%s)', v_req.blood_group),
    format('The %s blood request at %s has been cancelled by the requester.', v_req.blood_group, regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')),
    'system',
    '/dashboard/donor'
  FROM public.donor_responses dr
  JOIN public.donors d ON d.id = dr.donor_id
  JOIN public.profiles p ON p.id = d.profile_id
  WHERE dr.request_id = v_req.id
    AND d.profile_id IS NOT NULL
    AND p.is_active = true
    AND d.is_test = v_req.is_test
    AND p.is_test = v_req.is_test
  ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING;

  DELETE FROM internal.trusted_rpc_context WHERE txid = pg_catalog.txid_current();
  RETURN QUERY SELECT v_req.id, 'cancelled'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_blood_request(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_blood_request(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_donor_emergency_alerts()
RETURNS TABLE (
  response_id UUID,
  request_id UUID,
  response_status TEXT,
  blood_group TEXT,
  units_needed INT,
  hospital_name TEXT,
  address_text TEXT,
  current_stage INT,
  current_radius_km NUMERIC,
  deadline TIMESTAMPTZ,
  distance_km NUMERIC,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_caller_id UUID;
  v_donor_id UUID;
  v_donor_location extensions.geography;
  v_donor_is_test BOOLEAN;
  v_profile_role TEXT;
  v_profile_active BOOLEAN;
  v_profile_is_test BOOLEAN;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.role, p.is_active, p.is_test
  INTO v_profile_role, v_profile_active, v_profile_is_test
  FROM public.profiles p
  WHERE p.id = v_caller_id;

  IF v_profile_role IS NULL OR v_profile_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Active user profile required.' USING ERRCODE = '42501';
  END IF;

  IF v_profile_role NOT IN ('donor', 'admin') THEN
    RAISE EXCEPTION 'Access Denied: Donor role required.' USING ERRCODE = '42501';
  END IF;

  SELECT d.id, d.location, d.is_test
  INTO v_donor_id, v_donor_location, v_donor_is_test
  FROM public.donors d
  WHERE d.profile_id = v_caller_id;

  IF v_donor_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    dr.id AS response_id,
    br.id AS request_id,
    dr.status AS response_status,
    br.blood_group,
    br.units_needed,
    regexp_replace(br.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g') AS hospital_name,
    regexp_replace(br.address_text, '01[3-9][0-9]{8}', '[redacted]', 'g') AS address_text,
    br.current_stage,
    br.current_radius_km,
    br.deadline,
    GREATEST(
      0.5,
      round((extensions.ST_Distance(br.location, v_donor_location) / 500.0)::numeric) * 0.5
    )::numeric AS distance_km,
    br.created_at
  FROM public.donor_responses dr
  JOIN public.blood_requests br ON br.id = dr.request_id
  WHERE dr.donor_id = v_donor_id
    AND dr.status = 'pending'
    AND br.status = 'open'
    AND br.deadline > pg_catalog.clock_timestamp()
    AND br.is_test = COALESCE(v_donor_is_test, v_profile_is_test, false)
  ORDER BY br.created_at DESC
  LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION public.get_donor_emergency_alerts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_donor_emergency_alerts() TO authenticated, service_role;

-- ==============================================================================
-- 9. PRIVILEGED CASCADING SEARCH & ANTI-STARVATION RETRY-BACKOFF WORKER
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.process_emergency_cascades(
  p_batch_limit INT DEFAULT 50
)
RETURNS TABLE (
  outcome TEXT,
  expired_count INT,
  escalated_count INT,
  failed_count INT,
  matched_donors_count INT,
  notifications_sent INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, internal, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_started_at TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lock_acquired BOOLEAN := false;
  v_expired_count INT := 0;
  v_escalated_count INT := 0;
  v_failed_count INT := 0;
  v_matched_total INT := 0;
  v_notified_total INT := 0;
  v_outcome TEXT := 'completed';
  v_error_summary TEXT := NULL;
  v_candidate RECORD;
  v_req public.blood_requests%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_target_stage INT;
  v_target_radius_km NUMERIC(4, 1);
  v_target_radius_m DOUBLE PRECISION;
  v_compatible_groups TEXT[];
  v_total_window_sec DOUBLE PRECISION;
  v_next_duration_sec INT;
  v_next_escalation TIMESTAMPTZ;
  v_step_matched INT := 0;
  v_step_notified INT := 0;
  v_duration_ms INT := 0;
  v_err_state TEXT;
  v_new_fail_count INT;
  v_backoff_sec INT;
  v_retry_at TIMESTAMPTZ;
  v_sweep_now TIMESTAMPTZ;
  v_retry_cap INT;
BEGIN
  -- Minimum supported batch size is 2 so every sweep can allocate at least 1
  -- healthy request alongside a >=1-slot retry reservation (v_retry_cap),
  -- preventing sustained-load retry starvation that occurs at p_batch_limit = 1.
  IF p_batch_limit IS NULL OR p_batch_limit < 2 OR p_batch_limit > 500 THEN
    RAISE EXCEPTION 'p_batch_limit must be between 2 and 500.'
      USING ERRCODE = '22023';
  END IF;

  v_lock_acquired := pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('bloodradar:process_emergency_cascades')
  );
  IF NOT v_lock_acquired THEN
    INSERT INTO public.scheduler_logs (
      job_name, outcome, started_at, finished_at, duration_ms, batch_limit
    )
    VALUES (
      'process_emergency_cascades', 'skipped_locked', v_started_at, pg_catalog.clock_timestamp(), 0, p_batch_limit
    );

    RETURN QUERY SELECT 'skipped_locked'::text, 0, 0, 0, 0, 0;
    RETURN;
  END IF;

  INSERT INTO internal.trusted_rpc_context (txid, op)
  VALUES (pg_catalog.txid_current(), 'process_emergency_cascades')
  ON CONFLICT (txid) DO UPDATE SET op = EXCLUDED.op;

  -- ----------------------------------------------------------------------------
  -- STEP A: Bounded automatic expiration (independent of escalation backoff!)
  -- Bounded fairness: guarantees >= 1 healthy expiration (50% floor at min
  -- batch_limit=2, >= 80% for batch_limit >= 5), reserves GREATEST(1, 20%)
  -- slots (`pool_prio = 2`) for due expiry retries, and backfills any unused
  -- batch capacity with additional retries (`pool_prio = 3`).
  -- ----------------------------------------------------------------------------
  v_sweep_now := pg_catalog.clock_timestamp();
  v_retry_cap := GREATEST(1, floor(p_batch_limit * 0.2)::int);

  FOR v_candidate IN
    WITH due_pool AS (
      SELECT
        br.id,
        (br.expiry_failure_count > 0) AS is_retry,
        COALESCE(br.expiry_retry_after, br.deadline) AS due_at,
        br.deadline
      FROM public.blood_requests br
      WHERE br.status = 'open'
        AND br.deadline <= v_sweep_now
        AND (br.expiry_retry_after IS NULL OR br.expiry_retry_after <= v_sweep_now)
    ),
    healthy_ranked AS (
      SELECT id, 1 AS pool_prio, due_at, deadline,
             row_number() OVER (ORDER BY deadline ASC) AS rn
      FROM due_pool
      WHERE NOT is_retry
    ),
    retry_ranked AS (
      SELECT id, 2 AS pool_prio, due_at, deadline,
             row_number() OVER (ORDER BY due_at ASC, deadline ASC) AS rn
      FROM due_pool
      WHERE is_retry
    ),
    primary_retries AS (
      SELECT id, pool_prio, due_at, deadline
      FROM retry_ranked
      WHERE rn <= v_retry_cap
    ),
    primary_healthy AS (
      SELECT id, pool_prio, due_at, deadline
      FROM healthy_ranked
      WHERE rn <= (p_batch_limit - (SELECT count(*)::int FROM primary_retries))
    ),
    overflow_retries AS (
      SELECT id, 3 AS pool_prio, due_at, deadline
      FROM retry_ranked
      WHERE rn > v_retry_cap
        AND rn <= v_retry_cap + GREATEST(
          0,
          p_batch_limit
            - (SELECT count(*)::int FROM primary_retries)
            - (SELECT count(*)::int FROM primary_healthy)
        )
    )
    SELECT id
    FROM (
      SELECT id, pool_prio, due_at, deadline FROM primary_healthy
      UNION ALL
      SELECT id, pool_prio, due_at, deadline FROM primary_retries
      UNION ALL
      SELECT id, pool_prio, due_at, deadline FROM overflow_retries
    ) selected
    ORDER BY pool_prio ASC, due_at ASC, deadline ASC
    LIMIT p_batch_limit
  LOOP
    BEGIN
      v_now := pg_catalog.clock_timestamp();

      SELECT * INTO v_req
      FROM public.blood_requests br
      WHERE br.id = v_candidate.id
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND OR v_req.status <> 'open' OR v_req.deadline > v_now THEN
        CONTINUE;
      END IF;

      UPDATE public.blood_requests
      SET status = 'expired',
          next_escalation_at = NULL,
          escalation_retry_after = NULL,
          escalation_failure_count = 0,
          expiry_retry_after = NULL,
          expiry_failure_count = 0,
          updated_at = v_now
      WHERE id = v_req.id;

      UPDATE public.notifications
      SET is_read = true
      WHERE request_id = v_req.id
        AND type IN ('emergency_alert', 'stage_expansion')
        AND is_read = false;

      INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
      SELECT
        d.profile_id,
        v_req.id,
        0,
        format('Emergency Request Expired (%s)', v_req.blood_group),
        format(
          'The %s blood request at %s reached its deadline and is now closed.',
          v_req.blood_group,
          regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')
        ),
        'request_expired',
        '/dashboard/donor'
      FROM public.donor_responses dr
      JOIN public.donors d ON d.id = dr.donor_id
      JOIN public.profiles p ON p.id = d.profile_id
      WHERE dr.request_id = v_req.id
        AND d.profile_id IS NOT NULL
        AND p.is_active = true
        AND d.is_test = v_req.is_test
        AND p.is_test = v_req.is_test
      ON CONFLICT (user_id, request_id, type, stage) WHERE request_id IS NOT NULL DO NOTHING;

      v_expired_count := v_expired_count + 1;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE;
      v_failed_count := v_failed_count + 1;

      BEGIN
        v_now := pg_catalog.clock_timestamp();
        SELECT expiry_failure_count + 1 INTO v_new_fail_count
        FROM public.blood_requests WHERE id = v_candidate.id FOR UPDATE SKIP LOCKED;

        IF v_new_fail_count IS NOT NULL THEN
          -- Bounded exponential backoff capped at 900s (15 min); never stops retrying permanently
          v_backoff_sec := LEAST(900, (60 * power(2, LEAST(v_new_fail_count - 1, 4)))::int);
          v_retry_at := v_now + pg_catalog.make_interval(secs => v_backoff_sec);

          UPDATE public.blood_requests
          SET expiry_failure_count = v_new_fail_count,
              expiry_retry_after = v_retry_at
          WHERE id = v_candidate.id AND status = 'open';
        END IF;

        v_error_summary := left(
          COALESCE(v_error_summary || '; ', '') || format('expire[%s]:%s(#%s)', v_candidate.id, v_err_state, COALESCE(v_new_fail_count, 1)),
          400
        );
      EXCEPTION WHEN OTHERS THEN
        v_error_summary := left(
          COALESCE(v_error_summary || '; ', '') || format('expire[%s]:%s(backoff_err)', v_candidate.id, v_err_state),
          400
        );
      END;
    END;
  END LOOP;

  -- ----------------------------------------------------------------------------
  -- STEP B: Bounded cascading search expansion (Stage 1 -> Stage 2 -> Stage 3)
  -- Bounded fairness: guarantees >= 50% healthy capacity at min batch_limit=2
  -- (>= 80% for batch_limit >= 5), reserves GREATEST(1, 20%) slots
  -- (`pool_prio = 2`) so retries cannot starve under sustained healthy load,
  -- and backfills any unused capacity with additional retries (`pool_prio = 3`).
  -- ----------------------------------------------------------------------------
  v_sweep_now := pg_catalog.clock_timestamp();

  FOR v_candidate IN
    WITH due_pool AS (
      SELECT
        br.id,
        (br.escalation_failure_count > 0) AS is_retry,
        COALESCE(br.escalation_retry_after, br.next_escalation_at) AS due_at,
        br.next_escalation_at
      FROM public.blood_requests br
      WHERE br.status = 'open'
        AND br.deadline > v_sweep_now
        AND br.current_stage IN (1, 2)
        AND br.next_escalation_at IS NOT NULL
        AND br.next_escalation_at <= v_sweep_now
        AND (br.escalation_retry_after IS NULL OR br.escalation_retry_after <= v_sweep_now)
    ),
    healthy_ranked AS (
      SELECT id, 1 AS pool_prio, due_at, next_escalation_at,
             row_number() OVER (ORDER BY next_escalation_at ASC) AS rn
      FROM due_pool
      WHERE NOT is_retry
    ),
    retry_ranked AS (
      SELECT id, 2 AS pool_prio, due_at, next_escalation_at,
             row_number() OVER (ORDER BY due_at ASC, next_escalation_at ASC) AS rn
      FROM due_pool
      WHERE is_retry
    ),
    primary_retries AS (
      SELECT id, pool_prio, due_at, next_escalation_at
      FROM retry_ranked
      WHERE rn <= v_retry_cap
    ),
    primary_healthy AS (
      SELECT id, pool_prio, due_at, next_escalation_at
      FROM healthy_ranked
      WHERE rn <= (p_batch_limit - (SELECT count(*)::int FROM primary_retries))
    ),
    overflow_retries AS (
      SELECT id, 3 AS pool_prio, due_at, next_escalation_at
      FROM retry_ranked
      WHERE rn > v_retry_cap
        AND rn <= v_retry_cap + GREATEST(
          0,
          p_batch_limit
            - (SELECT count(*)::int FROM primary_retries)
            - (SELECT count(*)::int FROM primary_healthy)
        )
    )
    SELECT id
    FROM (
      SELECT id, pool_prio, due_at, next_escalation_at FROM primary_healthy
      UNION ALL
      SELECT id, pool_prio, due_at, next_escalation_at FROM primary_retries
      UNION ALL
      SELECT id, pool_prio, due_at, next_escalation_at FROM overflow_retries
    ) selected
    ORDER BY pool_prio ASC, due_at ASC, next_escalation_at ASC
    LIMIT p_batch_limit
  LOOP
    BEGIN
      v_now := pg_catalog.clock_timestamp();

      SELECT * INTO v_req
      FROM public.blood_requests br
      WHERE br.id = v_candidate.id
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND
         OR v_req.status <> 'open'
         OR v_req.deadline <= v_now
         OR v_req.current_stage NOT IN (1, 2)
         OR v_req.next_escalation_at IS NULL
         OR v_req.next_escalation_at > v_now THEN
        CONTINUE;
      END IF;

      IF v_req.current_stage = 1 THEN
        v_target_stage := 2;
        v_target_radius_km := 5.0;
        v_target_radius_m := 5000.0;
        v_total_window_sec := EXTRACT(EPOCH FROM (v_req.deadline - v_req.created_at));
        v_next_duration_sec := public.compute_stage_duration_sec(2, v_total_window_sec, v_req.is_test);
        IF v_req.next_escalation_at + pg_catalog.make_interval(secs => v_next_duration_sec) < v_req.deadline THEN
          v_next_escalation := v_req.next_escalation_at + pg_catalog.make_interval(secs => v_next_duration_sec);
        ELSE
          v_next_escalation := NULL;
        END IF;
      ELSE
        v_target_stage := 3;
        v_target_radius_km := 10.0;
        v_target_radius_m := 10000.0;
        v_next_duration_sec := v_req.stage_duration_seconds;
        v_next_escalation := NULL;
      END IF;

      v_compatible_groups := public.get_compatible_donor_groups(v_req.blood_group);

      UPDATE public.blood_requests
      SET current_stage = v_target_stage,
          current_radius_km = v_target_radius_km,
          stage_duration_seconds = v_next_duration_sec,
          stage_started_at = v_now,
          last_expanded_at = v_now,
          next_escalation_at = v_next_escalation,
          escalation_retry_after = NULL,
          escalation_failure_count = 0,
          updated_at = v_now
      WHERE id = v_req.id;

      WITH eligible_new_donors AS (
        SELECT d.id AS donor_id, d.profile_id
        FROM public.donors d
        JOIN public.profiles p ON p.id = d.profile_id
        WHERE d.location IS NOT NULL
          AND d.is_available = true
          AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at <= v_now)
          AND d.blood_group = ANY(v_compatible_groups)
          AND d.is_demo = false
          AND d.is_test = v_req.is_test
          AND d.profile_id IS NOT NULL
          AND d.profile_id <> v_req.requester_id
          AND p.is_active = true
          AND p.role = 'donor'
          AND p.is_test = v_req.is_test
          AND extensions.ST_DWithin(d.location, v_req.location, v_target_radius_m)
          AND NOT EXISTS (
            SELECT 1 FROM public.donor_responses dr
            WHERE dr.request_id = v_req.id
              AND dr.donor_id = d.id
          )
        ORDER BY extensions.ST_Distance(d.location, v_req.location) ASC
        LIMIT 50
      ),
      inserted_responses AS (
        INSERT INTO public.donor_responses (request_id, donor_id, status)
        SELECT v_req.id, endon.donor_id, 'pending'
        FROM eligible_new_donors endon
        ON CONFLICT ON CONSTRAINT uq_request_donor_response DO NOTHING
        RETURNING donor_id
      ),
      inserted_notifications AS (
        INSERT INTO public.notifications (user_id, request_id, stage, title, message, type, link)
        SELECT
          endon.profile_id,
          v_req.id,
          v_target_stage,
          format(
            'Urgent %s Blood Needed (%s unit%s)',
            v_req.blood_group,
            v_req.units_needed,
            CASE WHEN v_req.units_needed > 1 THEN 's' ELSE '' END
          ),
          format(
            'Expanded Stage %s proximity match within %s km at %s. On-site hospital screening and crossmatching are required before donation.',
            v_target_stage,
            v_target_radius_km::int,
            regexp_replace(v_req.hospital_name, '01[3-9][0-9]{8}', '[redacted]', 'g')
          ),
          'emergency_alert',
          '/dashboard/donor'
        FROM inserted_responses ir
        JOIN eligible_new_donors endon ON endon.donor_id = ir.donor_id
        ON CONFLICT (user_id, request_id)
          WHERE request_id IS NOT NULL AND type IN ('emergency_alert', 'stage_expansion')
          DO NOTHING
        RETURNING id
      )
      SELECT
        (SELECT count(*)::int FROM inserted_responses),
        (SELECT count(*)::int FROM inserted_notifications)
      INTO v_step_matched, v_step_notified;

      v_escalated_count := v_escalated_count + 1;
      v_matched_total := v_matched_total + COALESCE(v_step_matched, 0);
      v_notified_total := v_notified_total + COALESCE(v_step_notified, 0);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE;
      v_failed_count := v_failed_count + 1;

      BEGIN
        v_now := pg_catalog.clock_timestamp();
        SELECT * INTO v_req
        FROM public.blood_requests br
        WHERE br.id = v_candidate.id
        FOR UPDATE SKIP LOCKED;

        IF FOUND AND v_req.status = 'open' THEN
          v_new_fail_count := COALESCE(v_req.escalation_failure_count, 0) + 1;
          v_backoff_sec := LEAST(900, (60 * power(2, LEAST(v_new_fail_count - 1, 4)))::int);
          v_retry_at := LEAST(v_req.deadline, v_now + pg_catalog.make_interval(secs => v_backoff_sec));

          UPDATE public.blood_requests
          SET escalation_failure_count = v_new_fail_count,
              escalation_retry_after = v_retry_at
          WHERE id = v_req.id;
        ELSE
          v_new_fail_count := 1;
        END IF;

        v_error_summary := left(
          COALESCE(v_error_summary || '; ', '') || format('expand[%s]:%s(#%s)', v_candidate.id, v_err_state, v_new_fail_count),
          400
        );
      EXCEPTION WHEN OTHERS THEN
        v_error_summary := left(
          COALESCE(v_error_summary || '; ', '') || format('expand[%s]:%s(backoff_err)', v_candidate.id, v_err_state),
          400
        );
      END;
    END;
  END LOOP;

  -- Prune scheduler logs older than 30 days
  DELETE FROM public.scheduler_logs
  WHERE started_at < v_started_at - interval '30 days';

  DELETE FROM internal.trusted_rpc_context WHERE txid = pg_catalog.txid_current();

  IF v_failed_count > 0 AND (v_expired_count + v_escalated_count) = 0 THEN
    v_outcome := 'failed';
  ELSIF v_failed_count > 0 THEN
    v_outcome := 'completed_with_errors';
  END IF;

  v_duration_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - v_started_at)) * 1000)::int);

  INSERT INTO public.scheduler_logs (
    job_name, outcome, started_at, finished_at, duration_ms, batch_limit,
    expired_count, escalated_count, failed_count, matched_donors_count, notifications_sent, error_summary
  )
  VALUES (
    'process_emergency_cascades', v_outcome, v_started_at, pg_catalog.clock_timestamp(), v_duration_ms, p_batch_limit,
    v_expired_count, v_escalated_count, v_failed_count, v_matched_total, v_notified_total, v_error_summary
  );

  RETURN QUERY SELECT
    v_outcome,
    v_expired_count,
    v_escalated_count,
    v_failed_count,
    v_matched_total,
    v_notified_total;
END;
$$;

REVOKE ALL ON FUNCTION public.process_emergency_cascades(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_emergency_cascades(INT) TO service_role;

CREATE OR REPLACE FUNCTION public.get_platform_statistics()
RETURNS TABLE (
  total_donors bigint,
  real_donors bigint,
  demo_donors bigint,
  active_requests bigint,
  completed_donations bigint,
  has_demo_data boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (SELECT count(*) FROM public.donors WHERE is_test = false)::bigint AS total_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = false AND is_test = false)::bigint AS real_donors,
    (SELECT count(*) FROM public.donors WHERE is_demo = true AND is_test = false)::bigint AS demo_donors,
    (SELECT count(*) FROM public.blood_requests WHERE status = 'open' AND is_test = false AND deadline > pg_catalog.clock_timestamp())::bigint AS active_requests,
    (SELECT count(*) FROM public.donation_history WHERE is_test = false)::bigint AS completed_donations,
    EXISTS (SELECT 1 FROM public.donors WHERE is_demo = true AND is_test = false) AS has_demo_data;
$$;

REVOKE ALL ON FUNCTION public.get_platform_statistics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_statistics() TO anon, authenticated, service_role;

COMMIT;

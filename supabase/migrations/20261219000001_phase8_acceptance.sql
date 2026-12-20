BEGIN;
SET LOCAL lock_timeout='4s';
-- Reject drift and pre-existing active commitments before introducing the slot ledger.
DO $$ BEGIN
 IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND
    (proname,md5(replace(prosrc,chr(13),''))) IN (
     ('protect_blood_request_lifecycle','a3dca57cb3ee688fc3ecb92117c51a43'),
     ('protect_donor_responses','acc43631bc504e48182b2683057102d2'),
     ('cancel_blood_request','1869bbbe9e3f7d880a30ed0dfafbbf69'),
     ('get_donor_emergency_alerts','69683b96ebf6b4e5d5215833b5ff460d'),
     ('get_accepted_donor_contact','197be73de10a072c19e54bc1272cb2ba')))<>5
 THEN RAISE EXCEPTION 'Phase 07 function drift'; END IF;
 IF EXISTS (SELECT FROM public.donor_responses a JOIN public.blood_requests r ON r.id=a.request_id
     WHERE a.status='accepted' AND r.status IN ('open','locked'))
 THEN RAISE EXCEPTION 'Existing commitments require review'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_accepted_donor_contact(p_request_id uuid,p_donor_id uuid)
RETURNS TABLE(donor_id uuid,full_name text,phone text,blood_group text,responded_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.id,p.full_name,p.phone,d.blood_group,a.responded_at
 FROM public.blood_requests b JOIN public.profiles owner ON owner.id=b.requester_id
 JOIN public.donor_responses a ON a.request_id=b.id AND a.status='accepted'
 JOIN public.donors d ON d.id=a.donor_id JOIN public.profiles p ON p.id=d.profile_id
 WHERE b.id=p_request_id AND d.id=p_donor_id AND owner.id=auth.uid() AND owner.is_active
   AND owner.role='requester' AND owner.is_test=b.is_test AND b.status IN ('open','locked')
   AND b.deadline>clock_timestamp() AND p.is_active AND p.role='donor' AND NOT d.is_demo
   AND b.is_test=p.is_test AND b.is_test=d.is_test
$$;
REVOKE ALL ON FUNCTION public.get_accepted_donor_contact(uuid,uuid) FROM PUBLIC,anon;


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
       AND NOT v_in_cascade_ctx AND NOT (OLD.status='locked' AND NEW.status='open' AND EXISTS (SELECT FROM internal.trusted_rpc_context WHERE txid=txid_current() AND op='phase8_response')) THEN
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
      IF OLD.status='locked' AND NEW.status='open' AND OLD.deadline>v_now AND EXISTS (
        SELECT FROM internal.trusted_rpc_context WHERE txid=txid_current() AND op='phase8_response'
      ) THEN NULL;
      ELSIF OLD.status='locked' AND v_in_cancel_ctx AND
        (NEW.status='cancelled' OR (NEW.status='expired' AND OLD.deadline<=v_now)) THEN NULL;
      ELSIF OLD.status = 'open' AND NEW.status IN ('locked', 'cancelled', 'expired') THEN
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
      ELSIF OLD.status='accepted' AND NEW.status='declined' AND EXISTS (SELECT FROM internal.trusted_rpc_context WHERE txid=txid_current() AND op='phase8_response') THEN NULL;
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

  IF v_req.status NOT IN ('open','locked') THEN
    RAISE EXCEPTION 'Only active requests can be cancelled (current status: %).', v_req.status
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
    AND ((dr.status = 'pending' AND br.status='open') OR (dr.status='accepted' AND br.status IN ('open','locked')))
    AND br.deadline > pg_catalog.clock_timestamp()
    AND br.is_test = COALESCE(v_donor_is_test, v_profile_is_test, false)
  ORDER BY (dr.status='accepted') DESC, br.created_at DESC
  LIMIT 50;
END;
$$;

-- One commitment per donor. Capacity is serialized on the parent request.
-- Slots stop blocking at deadline even before the next scheduler tick.
CREATE TABLE internal.phase8_slots (
  donor_id uuid PRIMARY KEY REFERENCES public.donors(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES public.blood_requests(id) ON DELETE CASCADE,
  deadline timestamptz NOT NULL
);
CREATE INDEX phase8_request_slots ON internal.phase8_slots(request_id);
CREATE TABLE internal.phase8_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL, donor_id uuid, actor_id uuid,
  event text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON internal.phase8_slots, internal.phase8_events FROM PUBLIC, anon, authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.donor_responses FROM PUBLIC,anon,authenticated;

CREATE FUNCTION internal.finish_response_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status IN ('cancelled','expired','completed') THEN
    DELETE FROM internal.phase8_slots WHERE request_id=NEW.id;
  END IF;
  INSERT INTO internal.phase8_events(request_id,actor_id,event)
    VALUES(NEW.id,auth.uid(),NEW.status);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.finish_response_lock() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER phase8_close AFTER UPDATE OF status ON public.blood_requests
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION internal.finish_response_lock();

CREATE FUNCTION public.respond_to_request(p_request_id uuid, p_action text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := auth.uid();
  req public.blood_requests%ROWTYPE;
  donor public.donors%ROWTYPE;
  response public.donor_responses%ROWTYPE;
  capacity int;
  taken int;
  stamp timestamptz;
  outcome text;
BEGIN
  IF actor IS NULL OR p_action IS NULL OR p_action NOT IN ('accept','withdraw','decline') THEN
    RAISE EXCEPTION 'Authentication and valid action required' USING ERRCODE='42501';
  END IF;
  -- Resolve the caller first. Never accept a client-supplied donor identifier.
  PERFORM 1 FROM public.profiles p WHERE p.id=actor AND p.is_active AND p.role='donor' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active donor required' USING ERRCODE='42501'; END IF;
  SELECT * INTO donor FROM public.donors WHERE profile_id=actor AND NOT is_demo FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT * INTO req FROM public.blood_requests b WHERE b.id=p_request_id AND b.requester_id<>actor
    AND b.is_test=donor.is_test AND EXISTS (
      SELECT 1 FROM public.donor_responses a WHERE a.request_id=b.id AND a.donor_id=donor.id
    ) FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT * INTO response FROM public.donor_responses
    WHERE donor_id=donor.id AND request_id=req.id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  stamp := clock_timestamp();
  IF req.status NOT IN ('open','locked') OR req.deadline<=stamp THEN RETURN 'closed'; END IF;
  IF p_action='accept' AND response.status='accepted' THEN RETURN 'already_accepted'; END IF;
  IF p_action='withdraw' THEN
    IF response.status<>'accepted' THEN RETURN 'unavailable'; END IF;
  ELSIF req.status<>'open' OR response.status<>'pending' THEN RETURN 'unavailable';
  END IF;
  capacity := CASE WHEN req.single_donor THEN 1 ELSE req.units_needed END;
  IF p_action='accept' THEN
    IF donor.is_available IS NOT TRUE OR donor.cooldown_ends_at>stamp
      OR NOT (donor.blood_group=ANY(public.get_compatible_donor_groups(req.blood_group)))
      OR extensions.ST_DWithin(donor.location,req.location,req.current_radius_km*1000) IS NOT TRUE
      OR NOT EXISTS (SELECT FROM public.profiles p WHERE p.id=req.requester_id AND p.is_active AND p.is_test=req.is_test)
    THEN RETURN 'ineligible'; END IF;
    SELECT count(*) INTO taken FROM public.donor_responses WHERE request_id=req.id AND status='accepted';
    IF taken>=capacity THEN RETURN 'full'; END IF;
    INSERT INTO internal.phase8_slots AS s(donor_id,request_id,deadline)
      VALUES(donor.id,req.id,req.deadline)
      ON CONFLICT(donor_id) DO UPDATE SET request_id=EXCLUDED.request_id,deadline=EXCLUDED.deadline
      WHERE s.deadline<=clock_timestamp();
    IF NOT FOUND THEN RETURN 'busy'; END IF;
    outcome := 'accepted';
  ELSE
    outcome := CASE WHEN p_action='withdraw' THEN 'withdrawn' ELSE 'declined' END;
  END IF;
  INSERT INTO internal.trusted_rpc_context(txid,op) VALUES(txid_current(),'phase8_response');
  UPDATE public.donor_responses SET status=CASE WHEN p_action='accept' THEN 'accepted' ELSE 'declined' END,
    responded_at=stamp WHERE id=response.id;
  IF p_action='withdraw' THEN
    DELETE FROM internal.phase8_slots WHERE donor_id=donor.id AND request_id=req.id;
    UPDATE public.blood_requests SET status='open',
      next_escalation_at=CASE WHEN req.status='locked' AND req.current_stage<3
        THEN least(req.deadline,greatest(stamp,req.stage_started_at+make_interval(secs=>req.stage_duration_seconds)))
        ELSE req.next_escalation_at END,updated_at=stamp WHERE id=req.id;
    -- Existing matches stay pending while full. Restore their alerts only on reopening.
    IF req.status='locked' THEN
      UPDATE public.notifications n SET is_read=false WHERE request_id=req.id
        AND type IN ('emergency_alert','stage_expansion') AND EXISTS (
          SELECT FROM public.donor_responses a JOIN public.donors d ON d.id=a.donor_id
          WHERE a.request_id=req.id AND a.status='pending' AND d.profile_id=n.user_id);
    END IF;
  ELSIF p_action='accept' THEN
    UPDATE public.blood_requests SET status=CASE WHEN taken+1=capacity THEN 'locked' ELSE 'open' END,
      updated_at=stamp WHERE id=req.id;
  END IF;
  UPDATE public.notifications SET is_read=true WHERE request_id=req.id
    AND type IN ('emergency_alert','stage_expansion') AND NOT is_read
    AND (user_id=actor OR (p_action='accept' AND taken+1=capacity));
  INSERT INTO internal.phase8_events(request_id,donor_id,actor_id,event)
    VALUES(req.id,donor.id,actor,outcome);
  DELETE FROM internal.trusted_rpc_context WHERE txid=txid_current();
  RETURN outcome;
END $$;
REVOKE ALL ON FUNCTION public.respond_to_request(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.respond_to_request(uuid,text) TO authenticated;

-- The owner can coordinate only with a currently committed donor.
CREATE FUNCTION public.my_accepted_donors()
RETURNS TABLE(request_id uuid,full_name text,phone text,blood_group text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.id,p.full_name,p.phone,d.blood_group
  FROM public.blood_requests b JOIN public.profiles owner ON owner.id=b.requester_id
  JOIN internal.phase8_slots s ON s.request_id=b.id
  JOIN public.donors d ON d.id=s.donor_id JOIN public.profiles p ON p.id=d.profile_id
  WHERE owner.id=auth.uid() AND owner.is_active AND owner.role='requester'
    AND b.status IN ('open','locked') AND b.deadline>clock_timestamp()
    AND p.is_active AND p.role='donor' AND NOT d.is_demo AND b.is_test=p.is_test
    AND b.is_test=d.is_test AND owner.is_test=b.is_test
$$;
REVOKE ALL ON FUNCTION public.my_accepted_donors() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_accepted_donors() TO authenticated;


NOTIFY pgrst, 'reload schema';
COMMIT;

BEGIN;
SET LOCAL lock_timeout='4s';

-- Extend the existing protected donor update path only for the duration of confirmation.
DO $guard$
DECLARE body text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
 WHERE oid='public.protect_donor_fields()'::regprocedure
 AND md5(replace(prosrc,chr(13),''))='30b525e2f3c742840801ba2db470abf2';
 IF strpos(body, 'tc.op = ''complete_donor_onboarding''')=0 THEN RAISE EXCEPTION 'Unexpected donor guard'; END IF;
 EXECUTE replace(body,'tc.op = ''complete_donor_onboarding''',
   'tc.op IN (''complete_donor_onboarding'', ''phase9_confirmation'')');
END $guard$;

CREATE TABLE internal.donation_reports (
 response_id uuid PRIMARY KEY REFERENCES public.donor_responses(id) ON DELETE CASCADE,
 reported_at timestamptz NOT NULL,
 confirmed_at timestamptz
);
REVOKE ALL ON internal.donation_reports FROM PUBLIC, anon, authenticated;
CREATE UNIQUE INDEX one_donation_per_match ON public.donation_history(request_id,donor_id)
 WHERE request_id IS NOT NULL;

CREATE FUNCTION internal.protect_report() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM internal.donation_reports WHERE response_id=OLD.id) THEN
   RAISE EXCEPTION 'A reported donation cannot be withdrawn' USING ERRCODE='22023';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.protect_report() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER preserve_report BEFORE UPDATE OF status ON public.donor_responses
 FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION internal.protect_report();

CREATE FUNCTION public.my_donation_progress()
RETURNS TABLE(response_id uuid,request_id uuid,hospital_name text,volunteer text,
 reported_at timestamptz,confirmed_at timestamptz,cooldown_until timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id,b.id,b.hospital_name,p.full_name::text,r.reported_at,r.confirmed_at,
   CASE WHEN p.id=auth.uid() THEN d.cooldown_ends_at END
 FROM public.donor_responses a
 JOIN public.donors d ON d.id=a.donor_id
 JOIN public.profiles p ON p.id=d.profile_id
 JOIN public.blood_requests b ON b.id=a.request_id
 JOIN public.profiles o ON o.id=b.requester_id
 LEFT JOIN internal.donation_reports r ON r.response_id=a.id
 WHERE a.status='accepted' AND p.is_test=b.is_test AND d.is_test=b.is_test AND o.is_test=b.is_test
 AND ((p.id=auth.uid() AND p.role='donor' AND p.is_active AND
       (r.response_id IS NOT NULL OR (b.status IN ('open','locked') AND b.deadline>clock_timestamp())))
   OR (o.id=auth.uid() AND o.role='requester' AND o.is_active AND r.response_id IS NOT NULL))
 ORDER BY r.confirmed_at DESC NULLS FIRST,b.created_at DESC
$$;

CREATE FUNCTION public.record_donation(p_response_id uuid,p_action text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid:=auth.uid();
 donor public.donors%ROWTYPE;
 req public.blood_requests%ROWTYPE;
 report internal.donation_reports%ROWTYPE;
 stamp timestamptz;
 days integer;
 rid uuid;
BEGIN
 IF actor IS NULL OR p_action IS NULL OR p_action NOT IN ('report','confirm') THEN RETURN 'unavailable'; END IF;
 SELECT a.request_id INTO rid FROM public.donor_responses a
 JOIN public.donors d ON d.id=a.donor_id
 JOIN public.blood_requests b ON b.id=a.request_id
 JOIN public.profiles p ON p.id=actor AND p.is_active AND p.is_test=b.is_test
 WHERE a.id=p_response_id AND a.status='accepted' AND d.is_test=b.is_test AND NOT d.is_demo
 AND ((p_action='report' AND p.role='donor' AND d.profile_id=actor)
   OR (p_action='confirm' AND p.role='requester' AND b.requester_id=actor))
 FOR SHARE OF p;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;

 SELECT d.* INTO donor FROM public.donors d JOIN public.donor_responses a ON a.donor_id=d.id
 WHERE a.id=p_response_id FOR UPDATE OF d;
 SELECT * INTO req FROM public.blood_requests WHERE id=rid FOR UPDATE;
 IF req.id IS NULL OR donor.id IS NULL OR NOT EXISTS(SELECT FROM public.donor_responses
   WHERE id=p_response_id AND status='accepted' AND donor_id=donor.id AND request_id=req.id FOR UPDATE)
 THEN RETURN 'unavailable'; END IF;
 SELECT * INTO report FROM internal.donation_reports WHERE response_id=p_response_id;
 stamp:=clock_timestamp();
 IF p_action='report' THEN
   IF report.response_id IS NOT NULL THEN RETURN 'already_reported'; END IF;
   IF req.status NOT IN ('open','locked') OR req.deadline<=stamp OR donor.cooldown_ends_at>stamp
     OR NOT EXISTS(SELECT FROM internal.phase8_slots WHERE donor_id=donor.id AND request_id=req.id)
   THEN RETURN 'unavailable'; END IF;
   INSERT INTO internal.donation_reports(response_id,reported_at) VALUES(p_response_id,stamp);
   RETURN 'reported';
 END IF;
 IF report.response_id IS NULL THEN RETURN 'unavailable'; END IF;
 IF report.confirmed_at IS NOT NULL THEN RETURN 'already_confirmed'; END IF;
 SELECT (value->>'cooldown_days')::integer INTO STRICT days FROM public.system_settings WHERE key='cooldown_policy';
 IF days IS NULL OR days NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION 'Invalid cooldown'; END IF;
 INSERT INTO internal.trusted_rpc_context(txid,op) VALUES(txid_current(),'phase9_confirmation');
 UPDATE public.donors SET last_donation_date=greatest(last_donation_date,(report.reported_at AT TIME ZONE 'Asia/Dhaka')::date),
     cooldown_ends_at=greatest(cooldown_ends_at,stamp+days*interval '24 hours'),is_available=false WHERE id=donor.id;
 DELETE FROM internal.trusted_rpc_context WHERE txid=txid_current() AND op='phase9_confirmation';
 UPDATE internal.donation_reports SET confirmed_at=stamp WHERE response_id=p_response_id;
 INSERT INTO public.donation_history(request_id,donor_id,requester_id,units_donated,donation_date,hospital_name,is_test)
 VALUES(req.id,donor.id,actor,1,report.reported_at,req.hospital_name,req.is_test);
 IF req.status='locked' AND (SELECT count(*) FROM public.donation_history WHERE request_id=req.id)
    >= (CASE WHEN req.single_donor THEN 1 ELSE req.units_needed END) THEN
   UPDATE public.blood_requests SET status='completed' WHERE id=req.id;
 END IF;
 RETURN 'confirmed';
END $$;
REVOKE ALL ON FUNCTION public.record_donation(uuid,text),public.my_donation_progress() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_donation(uuid,text),public.my_donation_progress() TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

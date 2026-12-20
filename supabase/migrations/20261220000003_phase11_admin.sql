BEGIN;
SET LOCAL lock_timeout='4s';

CREATE TABLE internal.request_reviews(
 request_id uuid PRIMARY KEY REFERENCES public.blood_requests ON DELETE CASCADE,
 state text NOT NULL CHECK(state IN ('reviewed','flagged'))
);
CREATE TABLE internal.admin_suspensions(
 profile_id uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE
);
REVOKE ALL ON internal.request_reviews,internal.admin_suspensions FROM PUBLIC,anon,authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.admin_logs FROM PUBLIC,anon,authenticated;

-- Existing sessions must lose private table access when suspended.
CREATE FUNCTION public.active_session() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public.profiles WHERE id=auth.uid() AND is_active)
$$;
REVOKE ALL ON FUNCTION public.active_session() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.active_session() TO authenticated;
DO $policies$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['profiles','donors','blood_requests','donor_responses','notifications','donation_history']
 LOOP
   EXECUTE format('CREATE POLICY phase11_active ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.active_session())) WITH CHECK ((SELECT public.active_session()))',t);
 END LOOP;
END $policies$;

-- Serialize new requests against suspension. Donor acceptance already locks its profile.
CREATE FUNCTION internal.check_requester_active() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM public.profiles WHERE id=NEW.requester_id AND is_active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active requester required' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.check_requester_active() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER require_active_requester BEFORE INSERT ON public.blood_requests
 FOR EACH ROW EXECUTE FUNCTION internal.check_requester_active();

CREATE FUNCTION public.admin_action(p_target uuid,p_action text,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid:=auth.uid();
 sandbox boolean;
 enabled boolean;
 category text;
 desired text;
BEGIN
 SELECT is_test INTO sandbox FROM public.profiles WHERE id=actor AND role='admin' AND is_active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
 IF p_reason IS NULL OR p_reason NOT IN ('safety','duplicate','policy','verified','resolved')
 OR p_action IS NULL OR p_target IS NULL THEN RETURN 'invalid'; END IF;
 IF p_action IN ('flag','review') THEN
   category:='request';
   PERFORM FROM public.blood_requests WHERE id=p_target AND is_test=sandbox FOR UPDATE;
   IF NOT FOUND THEN RETURN 'unavailable'; END IF;
   desired:=CASE WHEN p_action='flag' THEN 'flagged' ELSE 'reviewed' END;
   INSERT INTO internal.request_reviews AS r VALUES(p_target,desired)
   ON CONFLICT(request_id) DO UPDATE SET state=excluded.state WHERE r.state<>excluded.state;
   IF NOT FOUND THEN RETURN 'unchanged'; END IF;
 ELSIF p_action IN ('suspend','reactivate') THEN
   category:='profile';
   SELECT is_active INTO enabled FROM public.profiles WHERE id=p_target AND id<>actor
     AND role IN ('requester','donor') AND is_test=sandbox FOR UPDATE;
   IF NOT FOUND THEN RETURN 'unavailable'; END IF;
   IF enabled=(p_action='reactivate') THEN RETURN 'unchanged'; END IF;
   IF p_action='suspend' THEN
     IF EXISTS(SELECT FROM public.blood_requests b WHERE b.requester_id=p_target
       AND b.status IN ('open','locked') AND b.deadline>clock_timestamp())
     OR EXISTS(SELECT FROM internal.phase8_slots s JOIN public.donors d ON d.id=s.donor_id
       WHERE d.profile_id=p_target AND s.deadline>clock_timestamp())
     OR EXISTS(SELECT FROM internal.donation_reports r JOIN public.donor_responses a ON a.id=r.response_id
       JOIN public.donors d ON d.id=a.donor_id JOIN public.blood_requests b ON b.id=a.request_id
       WHERE r.confirmed_at IS NULL AND (b.requester_id=p_target OR d.profile_id=p_target))
     THEN RETURN 'busy'; END IF;
     INSERT INTO internal.admin_suspensions VALUES(p_target) ON CONFLICT DO NOTHING;
   ELSE
     DELETE FROM internal.admin_suspensions WHERE profile_id=p_target;
     IF NOT FOUND THEN RETURN 'unavailable'; END IF;
   END IF;
   UPDATE public.profiles SET is_active=(p_action='reactivate') WHERE id=p_target;
 ELSE RETURN 'invalid';
 END IF;
 INSERT INTO public.admin_logs(admin_id,action,target_type,target_id,details)
 VALUES(actor,p_action,category,p_target,jsonb_build_object('reason',p_reason,'is_test',sandbox,'phase',11));
 RETURN 'saved';
END $$;

CREATE FUNCTION public.admin_overview(p_page integer DEFAULT 0,p_filter text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sandbox boolean; skip_rows integer:=least(greatest(p_page,0),100000)*15;
BEGIN
 SELECT is_test INTO sandbox FROM public.profiles WHERE id=auth.uid() AND role='admin' AND is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
 IF p_filter IS NULL OR p_filter !~ '^[0-9a-f-]{0,36}$' THEN RAISE EXCEPTION 'Invalid reference'; END IF;
 RETURN jsonb_build_object(
 'test',sandbox,
 'profiles',(SELECT count(*) FROM public.profiles WHERE is_test=sandbox),
 'suspended',(SELECT count(*) FROM internal.admin_suspensions s JOIN public.profiles p ON p.id=s.profile_id WHERE p.is_test=sandbox AND NOT p.is_active),
 'active',(SELECT count(*) FROM public.blood_requests WHERE is_test=sandbox AND status IN ('open','locked') AND deadline>statement_timestamp()),
 'flagged',(SELECT count(*) FROM internal.request_reviews r JOIN public.blood_requests b ON b.id=r.request_id WHERE b.is_test=sandbox AND r.state='flagged'),
 'worker',(SELECT jsonb_build_object('time',finished_at,'result',outcome,'errors',failed_count,'expanded',escalated_count,'expired',expired_count)
   FROM public.scheduler_logs WHERE job_name='process_emergency_cascades' ORDER BY started_at DESC LIMIT 1),
 'users',coalesce((SELECT jsonb_agg(u) FROM (
   SELECT p.id,p.role,p.is_active AS enabled,s.profile_id IS NOT NULL AS managed
   FROM public.profiles p LEFT JOIN internal.admin_suspensions s ON p.id=s.profile_id
   WHERE p.is_test=sandbox AND p.role IN ('requester','donor') AND p.id::text LIKE p_filter||'%'
   ORDER BY p.created_at DESC,p.id LIMIT 16 OFFSET skip_rows) u),'[]'::jsonb),
 'requests',coalesce((SELECT jsonb_agg(q) FROM (
   SELECT b.id,b.requester_id,b.current_stage AS stage,b.deadline,
     CASE WHEN b.status IN ('open','locked') AND b.deadline<=statement_timestamp() THEN 'expired' ELSE b.status END AS status,
     coalesce(r.state,'pending') AS review,
     (SELECT count(*) FROM internal.phase8_slots s WHERE s.request_id=b.id AND s.deadline>statement_timestamp()) AS commitments,
     CASE WHEN b.single_donor THEN 1 ELSE b.units_needed END AS capacity
   FROM public.blood_requests b LEFT JOIN internal.request_reviews r ON r.request_id=b.id
   WHERE b.is_test=sandbox AND (b.id::text LIKE p_filter||'%' OR b.requester_id::text LIKE p_filter||'%')
   ORDER BY coalesce(r.state='flagged',false) DESC,b.created_at DESC,b.id LIMIT 16 OFFSET skip_rows) q),'[]'::jsonb),
 'logs',coalesce((SELECT jsonb_agg(l) FROM (
   SELECT id,admin_id,target_id,action,details->>'reason' AS reason,created_at
   FROM public.admin_logs WHERE details->>'phase'='11' AND details->>'is_test'=sandbox::text
     AND target_id::text LIKE p_filter||'%' ORDER BY created_at DESC,id LIMIT 16 OFFSET skip_rows) l),'[]'::jsonb)
 );
END $$;
REVOKE ALL ON FUNCTION public.admin_overview(integer,text),public.admin_action(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_overview(integer,text),public.admin_action(uuid,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

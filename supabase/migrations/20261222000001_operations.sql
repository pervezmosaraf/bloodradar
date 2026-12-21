BEGIN;
SET LOCAL lock_timeout='4s';

CREATE TABLE internal.staff (
 id uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE,
 access_level text NOT NULL CHECK(access_level IN ('super','admin','moderator','support','analyst'))
);
DO $$
BEGIN
 IF (SELECT count(*) FROM public.profiles WHERE role='admin' AND is_active AND NOT is_test)>1 THEN
   RAISE EXCEPTION 'Owner selection required';
 END IF;
 INSERT INTO internal.staff SELECT id,'super' FROM public.profiles WHERE role='admin' AND is_active AND NOT is_test;
END $$;
CREATE TABLE internal.ops_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor uuid REFERENCES public.profiles ON DELETE SET NULL, sandbox boolean NOT NULL,
 event text NOT NULL, target uuid, occurred timestamptz DEFAULT now()
);
CREATE INDEX ops_scope ON internal.ops_events(sandbox,occurred DESC);
CREATE TABLE internal.helpdesk (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 category text NOT NULL, body text NOT NULL, state text NOT NULL DEFAULT 'Open', reply text, created_at timestamptz DEFAULT now()
);
CREATE TABLE internal.campaigns (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sandbox boolean NOT NULL,
 audience text NOT NULL, message text NOT NULL, recipients integer DEFAULT 0, created_at timestamptz DEFAULT now()
);
CREATE TABLE internal.deliveries (
 campaign uuid REFERENCES internal.campaigns ON DELETE CASCADE, recipient uuid REFERENCES public.profiles ON DELETE CASCADE,
 PRIMARY KEY(recipient,campaign)
);
CREATE TABLE internal.preferences(sandbox boolean PRIMARY KEY, config jsonb NOT NULL DEFAULT '{}');
INSERT INTO internal.preferences(sandbox) VALUES(false),(true);
CREATE TABLE internal.regions(
 profile uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE, district text, thana text
);
REVOKE ALL ON internal.staff,internal.ops_events,internal.helpdesk,internal.campaigns,internal.deliveries,internal.preferences,internal.regions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION internal.staff_access() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM auth.mfa_factors f WHERE f.user_id=p.id AND f.status='verified')
 AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','aal1')<>'aal2'
 THEN 'challenge' ELSE coalesce(s.access_level,'admin') END
 FROM public.profiles p LEFT JOIN internal.staff s ON s.id=p.id
 WHERE p.id=auth.uid() AND p.is_active AND p.role='admin'
$$;
CREATE FUNCTION internal.staff_gate(allowed text[], strong boolean DEFAULT false) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sandbox boolean;
BEGIN
 SELECT is_test INTO sandbox FROM public.profiles WHERE id=auth.uid() AND role='admin' AND is_active FOR SHARE;
 IF sandbox IS NULL OR NOT coalesce(internal.staff_access()=ANY(allowed),false) THEN
   RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
 IF strong AND coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','aal1')<>'aal2'
 THEN RAISE EXCEPTION 'Two-factor verification required' USING ERRCODE='42501'; END IF;
 RETURN sandbox;
END $$;
REVOKE ALL ON FUNCTION internal.staff_access(),internal.staff_gate(text[],boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Keep admin access to private rows inside the audited report functions.
CREATE FUNCTION public.staff_session() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public.profiles WHERE id=auth.uid() AND role='admin')
$$;
REVOKE ALL ON FUNCTION public.staff_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_session() TO authenticated,anon;
CREATE POLICY staff_own ON public.profiles AS RESTRICTIVE FOR ALL TO authenticated
 USING (id=auth.uid() OR NOT (SELECT public.staff_session()));
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['donors','blood_requests','donor_responses','notifications','donation_history','admin_logs','contact_messages','scheduler_logs','system_settings'] LOOP
   EXECUTE format('CREATE POLICY staff_rpc ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (NOT (SELECT public.staff_session()))',t);
 END LOOP;
END $$;

ALTER FUNCTION public.admin_action(uuid,text,text) SET SCHEMA internal;
ALTER FUNCTION public.admin_overview(integer,text) SET SCHEMA internal;
ALTER FUNCTION public.admin_donors(integer) SET SCHEMA internal;
ALTER FUNCTION public.admin_incomplete_donors(integer) SET SCHEMA internal;
REVOKE ALL ON FUNCTION internal.admin_action(uuid,text,text),internal.admin_overview(integer,text),internal.admin_donors(integer),internal.admin_incomplete_donors(integer) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.admin_action(p_target uuid,p_action text,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM internal.staff_gate(CASE WHEN p_action IN ('flag','review') THEN ARRAY['super','admin','moderator'] ELSE ARRAY['super','admin'] END);
 RETURN internal.admin_action(p_target,p_action,p_reason);
END $$;
CREATE FUNCTION public.admin_overview(p_page integer DEFAULT 0,p_filter text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM internal.staff_gate(ARRAY['super','admin']);
 RETURN internal.admin_overview(p_page,p_filter);
END $$;
CREATE FUNCTION public.admin_donors(p_page integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s boolean;
BEGIN
 s:=internal.staff_gate(ARRAY['super','admin']);
 INSERT INTO internal.ops_events(actor,sandbox,event) VALUES(auth.uid(),s,'admin_donors');
 RETURN internal.admin_donors(p_page);
END $$;
CREATE FUNCTION public.admin_incomplete_donors(p_page integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s boolean;
BEGIN
 s:=internal.staff_gate(ARRAY['super','admin']);
 INSERT INTO internal.ops_events(actor,sandbox,event) VALUES(auth.uid(),s,'admin_incomplete_donors');
 RETURN internal.admin_incomplete_donors(p_page);
END $$;

CREATE FUNCTION public.ops_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('role',internal.staff_access(),'test',is_test,
 'strong',coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','aal1')='aal2')
 FROM public.profiles WHERE id=auth.uid() AND is_active AND role='admin'
$$;

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(internal.staff_access() IN ('super','admin'),false)
$$;

CREATE FUNCTION public.ops_report(section text,query_text text DEFAULT '',pg integer DEFAULT 0,period text DEFAULT 'day',bg text DEFAULT '',area text DEFAULT '',mode text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s boolean; result jsonb; q text:=lower(trim(query_text)); skip integer;
 today date:=(now() AT TIME ZONE 'Asia/Dhaka')::date;
BEGIN
 IF pg IS NULL OR pg NOT BETWEEN 0 AND 100000 OR length(q)>100 OR length(area)>100 OR period NOT IN ('day','week','month') THEN RAISE EXCEPTION 'Bad filter'; END IF;
 skip:=pg*20;
 s:=internal.staff_gate(CASE
 WHEN section IN ('analytics','coverage') THEN ARRAY['super','admin','analyst']
 WHEN section='requests' THEN ARRAY['super','admin','moderator']
 WHEN section='tickets' THEN ARRAY['super','admin','support','moderator']
 WHEN section IN ('roles','settings') THEN ARRAY['super']
 ELSE ARRAY['super','admin'] END);
 IF section='analytics' THEN
 WITH users AS (SELECT role,(created_at AT TIME ZONE 'Asia/Dhaka')::date AS day FROM public.profiles WHERE is_test=s),
 donors AS (SELECT d.*,p.is_active AND d.is_available AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at<=now()) AS ready
 FROM public.donors d JOIN public.profiles p ON p.id=d.profile_id WHERE d.is_test=s AND p.is_test=s AND NOT d.is_demo),
 req AS (SELECT * FROM public.blood_requests WHERE is_test=s),
 hist AS (SELECT * FROM public.donation_history WHERE is_test=s),
 periods AS (SELECT generate_series(date_trunc(period,today::timestamp)-11*('1 '||period)::interval,date_trunc(period,today::timestamp),('1 '||period)::interval)::date AS day)
 SELECT jsonb_build_object(
 'metrics',jsonb_build_object('Users',(SELECT count(*) FROM users),'Donors',(SELECT count(*) FROM donors),
 'Requesters',(SELECT count(*) FROM users WHERE role='requester'),
 'Today',(SELECT count(*) FROM users WHERE day=today),'This week',(SELECT count(*) FROM users WHERE day>=date_trunc('week',today::timestamp)),
 'This month',(SELECT count(*) FROM users WHERE day>=date_trunc('month',today::timestamp)),
 'Available',(SELECT count(*) FROM donors WHERE ready),'Unavailable',(SELECT count(*) FROM donors WHERE NOT ready),
 'Active requests',(SELECT count(*) FROM req WHERE status IN ('open','locked') AND deadline>now()),
 'Completed',(SELECT count(*) FROM req WHERE status='completed'),'Donations',(SELECT count(*) FROM hist),
 'Completed %',(SELECT round(100.0*count(*) FILTER(WHERE status='completed')/nullif(count(*),0),1) FROM req),
 'Cancelled %',(SELECT round(100.0*count(*) FILTER(WHERE status='cancelled')/nullif(count(*),0),1) FROM req),
 'Finalized donation %',(SELECT round(100.0*count(*) FILTER(WHERE r.confirmed_at IS NOT NULL)/nullif(count(*),0),1) FROM internal.donation_reports r JOIN public.donor_responses a ON a.id=r.response_id JOIN req b ON b.id=a.request_id),
 'First acceptance (min)',(SELECT round(avg(extract(epoch FROM (t.ts-b.created_at)))/60,1) FROM req b JOIN LATERAL
 (SELECT min(occurred_at) ts FROM internal.phase8_events WHERE event='accepted' AND request_id=b.id) t ON true)),
 'growth',(SELECT jsonb_agg(jsonb_build_object('period',x.day,
 'registrations',(SELECT count(*) FROM users WHERE date_trunc(period,day::timestamp)::date=x.day),
 'donations',(SELECT count(*) FROM hist WHERE date_trunc(period,donation_date AT TIME ZONE 'Asia/Dhaka')::date=x.day),
 'requests',(SELECT count(*) FROM req WHERE date_trunc(period,created_at AT TIME ZONE 'Asia/Dhaka')::date=x.day)) ORDER BY x.day) FROM periods x),
 'groups',(SELECT jsonb_agg(jsonb_build_object('group',g,'donors',(SELECT count(*) FROM donors WHERE blood_group=g),
 'requests',(SELECT count(*) FROM req WHERE blood_group=g))) FROM unnest(ARRAY['A+','A-','B+','B-','O+','O-','AB+','AB-']) g),
 'leaders',(SELECT jsonb_agg(jsonb_build_object('rank',pos,'donations',n)) FROM
 (SELECT row_number() OVER(ORDER BY count(*) DESC) pos,count(*) n FROM hist GROUP BY donor_id ORDER BY count(*) DESC LIMIT 5) l)
 ) INTO result;
 ELSIF section='coverage' THEN
 WITH cells AS (
 SELECT d.location loc,1 donor FROM public.donors d WHERE d.is_test=s AND NOT d.is_demo AND (bg='' OR d.blood_group=bg)
 UNION ALL SELECT b.location,0 FROM public.blood_requests b WHERE b.is_test=s AND (bg='' OR b.blood_group=bg)
 ), grouped AS (SELECT floor(extensions.st_y(loc::extensions.geometry)*10)/10+0.05 lat,
 floor(extensions.st_x(loc::extensions.geometry)*10)/10+0.05 lng,sum(donor) donors,sum(1-donor) requests FROM cells GROUP BY 1,2)
 SELECT jsonb_build_object('cells',(SELECT jsonb_agg(jsonb_build_object('lat',lat,'lng',lng,'donors',CASE WHEN donors>=3 THEN donors END,
 'requests',CASE WHEN requests>=3 THEN requests END)) FROM grouped WHERE donors>=3 OR requests>=3),
 'areas',(SELECT jsonb_agg(x ORDER BY x.donors) FROM (
 SELECT coalesce(r.district,'Unspecified') district,coalesce(r.thana,'Unspecified') thana,count(*) donors FROM public.donors d
 LEFT JOIN internal.regions r ON d.profile_id=r.profile WHERE d.is_test=s AND NOT d.is_demo AND (bg='' OR d.blood_group=bg) GROUP BY 1,2) x)) INTO result;
 ELSIF section IN ('users','donors') THEN
 SELECT jsonb_agg(x) INTO result FROM (
 SELECT p.id,p.full_name AS name,p.phone,u.email,p.role,p.is_active AS active,u.email_confirmed_at IS NOT NULL verified,u.last_sign_in_at AS last_login,
 p.created_at AS joined,d.blood_group,d.address_text AS area,r.district,r.thana,
 CASE WHEN d.id IS NOT NULL THEN c.donor_id IS NOT NULL END AS sharing,d.last_donation_date,d.cooldown_ends_at AS next_eligible,
 CASE WHEN d.id IS NOT NULL THEN greatest(0,ceil(extract(epoch FROM d.cooldown_ends_at-now())/86400)) END AS days_left,
 (SELECT count(*) FROM public.donation_history h WHERE h.donor_id=d.id AND h.is_test=s) donations,
 CASE WHEN d.id IS NULL THEN NULL WHEN NOT p.is_active THEN 'inactive' WHEN d.cooldown_ends_at>now() THEN 'cooldown' WHEN d.is_available THEN 'available' ELSE 'paused' END availability,
 EXISTS(SELECT FROM public.profiles dup WHERE dup.id<>p.id AND dup.is_test=s AND dup.phone=p.phone) AS duplicate_phone
 FROM public.profiles p JOIN auth.users u ON u.id=p.id LEFT JOIN public.donors d ON d.profile_id=p.id AND d.is_test=s AND NOT d.is_demo
 LEFT JOIN internal.regions r ON r.profile=p.id LEFT JOIN internal.directory_consent c ON c.donor_id=d.id
 WHERE p.is_test=s AND p.role<>'admin' AND (section='users' OR d.id IS NOT NULL)
 AND strpos(lower(concat_ws(' ',p.full_name,p.phone,u.email,p.id)),q)>0
 AND (bg='' OR d.blood_group=bg) AND strpos(lower(concat_ws(' ',r.district,r.thana,d.address_text)),lower(area))>0
 AND (mode='' OR (mode='cooldown' AND d.cooldown_ends_at>now()) OR (mode='available' AND p.is_active AND d.is_available AND coalesce(d.cooldown_ends_at<=now(),true))
 OR (mode='unavailable' AND (NOT p.is_active OR NOT d.is_available OR d.cooldown_ends_at>now())))
 ORDER BY p.created_at DESC,p.id LIMIT 21 OFFSET skip) x;
 ELSIF section='requests' THEN
 SELECT jsonb_agg(x) INTO result FROM (
 SELECT b.id,b.hospital_name AS hospital,b.blood_group,b.units_needed,b.status,b.deadline,b.current_radius_km,
 coalesce(r.state,'pending') review,
 (SELECT count(*) FROM internal.phase8_slots a WHERE a.request_id=b.id AND a.deadline>now()) accepted,
 (SELECT count(*) FROM public.donation_history h WHERE h.request_id=b.id) confirmed,
 CASE WHEN b.single_donor THEN 1 ELSE b.units_needed END AS required_donors
 FROM public.blood_requests b LEFT JOIN internal.request_reviews r ON r.request_id=b.id
 WHERE b.is_test=s AND strpos(lower(concat_ws(' ',b.id,b.hospital_name)),q)>0 AND (bg='' OR b.blood_group=bg)
 AND (mode='' OR b.status=mode) ORDER BY b.created_at DESC,b.id LIMIT 21 OFFSET skip) x;
 ELSIF section='donations' THEN
 SELECT jsonb_agg(x) INTO result FROM (
 SELECT a.id,b.id AS request,b.status,b.hospital_name AS hospital,b.blood_group,p.full_name donor,r.reported_at,r.confirmed_at,
 CASE WHEN r.confirmed_at IS NOT NULL THEN 'confirmed' WHEN r.reported_at IS NOT NULL THEN 'awaiting requester' ELSE 'awaiting donor' END confirmation,
 (SELECT count(*) FROM public.donation_history h WHERE h.request_id=b.id) confirmed_units,
 CASE WHEN b.single_donor THEN 1 ELSE b.units_needed END target
 FROM public.donor_responses a JOIN public.blood_requests b ON b.id=a.request_id
 JOIN public.donors d ON d.id=a.donor_id JOIN public.profiles p ON p.id=d.profile_id
 LEFT JOIN internal.donation_reports r ON r.response_id=a.id
 WHERE b.is_test=s AND d.is_test=s AND p.is_test=s AND (r.response_id IS NOT NULL OR (a.status='accepted' AND b.status='locked' AND b.deadline>now()))
 AND strpos(lower(concat_ws(' ',p.full_name,b.hospital_name,b.id)),q)>0 AND (bg='' OR b.blood_group=bg)
 AND (mode='' OR (mode='pending' AND r.confirmed_at IS NULL) OR (mode='confirmed' AND r.confirmed_at IS NOT NULL))
 ORDER BY b.created_at DESC,a.id LIMIT 21 OFFSET skip) x;

 ELSIF section='tickets' THEN
 SELECT jsonb_agg(x) INTO result FROM (SELECT h.id,h.owner_id,h.category,h.body,h.state,h.reply,h.created_at FROM internal.helpdesk h JOIN public.profiles p ON p.id=h.owner_id
 WHERE p.is_test=s AND (mode='' OR h.state=mode) ORDER BY h.created_at DESC LIMIT 21 OFFSET skip) x;
 ELSIF section='security' THEN
 SELECT jsonb_build_object('Search clients at limit',(SELECT count(*) FROM internal.search_windows WHERE cardinality(hits)>=30 AND touched>now()-interval '1 min'),
 'Unverified accounts',(SELECT count(*) FROM auth.users u JOIN public.profiles p ON p.id=u.id WHERE p.is_test=s AND u.email_confirmed_at IS NULL),
 'Repeated phone groups',(SELECT count(*) FROM (SELECT phone FROM public.profiles WHERE is_test=s GROUP BY phone HAVING count(*)>1) dup),
 'Failed login audit events (24h)',CASE WHEN NOT s THEN (SELECT count(*) FROM auth.audit_log_entries WHERE created_at>now()-interval '24 hours' AND payload->>'action' IN ('login_failed','failed_login','login_failure')) END,
 'Unverified after one day',(SELECT count(*) FROM auth.users u JOIN public.profiles p ON p.id=u.id WHERE p.is_test=s AND u.email_confirmed_at IS NULL AND p.created_at<now()-interval '1 day'),
 'Last scheduler run',(SELECT max(finished_at) FROM public.scheduler_logs),
 'Backup verification',(SELECT config->>'backup' FROM internal.preferences WHERE sandbox=s),
 'Restore verification',(SELECT config->>'restore' FROM internal.preferences WHERE sandbox=s)) INTO result;
 ELSIF section='notifications' THEN
 SELECT jsonb_agg(x) INTO result FROM (SELECT id,audience,message,recipients,created_at FROM internal.campaigns WHERE sandbox=s ORDER BY created_at DESC LIMIT 21 OFFSET skip) x;
 ELSIF section='audit' THEN
 SELECT jsonb_agg(x) INTO result FROM (SELECT actor,event,target,occurred FROM internal.ops_events WHERE sandbox=s AND strpos(lower(concat_ws(' ',actor,event,target)),q)>0 ORDER BY occurred DESC LIMIT 21 OFFSET skip) x;
 ELSIF section='roles' THEN
 SELECT jsonb_agg(x) INTO result FROM (SELECT p.id,p.full_name AS name,coalesce(f.access_level,'admin') AS staff_role,p.is_active active,
 EXISTS(SELECT FROM auth.mfa_factors WHERE user_id=p.id AND status='verified') AS enrolled
 FROM public.profiles p LEFT JOIN internal.staff f ON p.id=f.id WHERE p.role='admin' AND p.is_test=s ORDER BY p.id LIMIT 21 OFFSET skip) x;
 ELSIF section='settings' THEN SELECT config INTO result FROM internal.preferences WHERE sandbox=s;
 ELSE RAISE EXCEPTION 'Unknown report'; END IF;
 IF section IN ('users','donors','roles','tickets','requests','donations') THEN
 INSERT INTO internal.ops_events(actor,sandbox,event,target)
 SELECT auth.uid(),s,'read '||section,(item->>'id')::uuid FROM jsonb_array_elements(result) AS item; END IF;
 RETURN coalesce(result,'[]'::jsonb);
END $$;

CREATE FUNCTION public.ops_change(task text, target_id uuid DEFAULT NULL, values_in jsonb DEFAULT '{}')
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s boolean; txt text:=trim(values_in->>'text'); kind text:=values_in->>'kind'; n integer; cfg jsonb;
BEGIN
 s:=internal.staff_gate(CASE WHEN task='ticket' THEN ARRAY['super','admin','support','moderator']
 WHEN task IN ('role','settings') THEN ARRAY['super'] ELSE ARRAY['super','admin'] END,true);
 IF jsonb_typeof(values_in) IS DISTINCT FROM 'object' OR length(values_in::text)>16000 THEN RAISE EXCEPTION 'Bad input'; END IF;
 IF task='ticket' AND kind IN ('Open','In review','Resolved','Declined') AND length(txt) BETWEEN 2 AND 800 THEN
 UPDATE internal.helpdesk h SET state=kind,reply=txt FROM public.profiles p WHERE h.owner_id=p.id AND p.is_test=s AND h.id=target_id;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 ELSIF task='reset_requested' THEN
 PERFORM FROM public.profiles WHERE id=target_id AND role<>'admin' AND is_test=s;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 ELSIF task='role' AND kind IN ('admin','moderator','support','analyst') THEN
 PERFORM FROM public.profiles WHERE id=target_id AND id<>auth.uid() AND is_test=s AND role='admin' FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 INSERT INTO internal.staff VALUES(target_id,kind) ON CONFLICT(id) DO UPDATE SET access_level=excluded.access_level WHERE internal.staff.access_level<>'super';
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 ELSIF task='cancel' AND kind IN ('duplicate','safety','policy') THEN
 PERFORM FROM public.blood_requests WHERE id=target_id AND is_test=s AND status IN ('open','locked') AND deadline>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unavailable'; END IF;
 INSERT INTO internal.trusted_rpc_context(txid,op) VALUES(txid_current(),'cancel_blood_request');
 UPDATE public.blood_requests SET status='cancelled',next_escalation_at=NULL,escalation_retry_after=NULL,escalation_failure_count=0,
 expiry_retry_after=NULL,expiry_failure_count=0,updated_at=now() WHERE id=target_id;
 DELETE FROM internal.trusted_rpc_context WHERE txid=txid_current();
 INSERT INTO public.notifications(user_id,request_id,stage,title,message,type,link)
 SELECT DISTINCT d.profile_id,target_id,0,'Request cancelled','An administrator cancelled this request.','system','/dashboard/donor'
 FROM public.donor_responses a JOIN public.donors d ON d.id=a.donor_id WHERE a.request_id=target_id AND d.is_test=s AND d.profile_id IS NOT NULL
 ON CONFLICT DO NOTHING;
 ELSIF task='announce' AND kind IN ('All','Donors','Incomplete','Eligible','Blood group','Area') AND length(txt) BETWEEN 5 AND 500 THEN
 PERFORM FROM internal.preferences WHERE sandbox=s FOR UPDATE;
 IF EXISTS(SELECT FROM internal.campaigns WHERE sandbox=s AND created_at>now()-interval '1 minute') THEN RETURN 'slow down'; END IF;
 INSERT INTO internal.campaigns(sandbox,audience,message) VALUES(s,kind,txt) RETURNING id INTO target_id;
 INSERT INTO internal.deliveries
 SELECT target_id,p.id FROM public.profiles p LEFT JOIN public.donors d ON p.id=d.profile_id AND d.is_test=s
 LEFT JOIN internal.regions r ON p.id=r.profile
 WHERE p.is_test=s AND p.is_active AND p.role<>'admin' AND (kind='All' OR (p.role='donor' AND
 (kind='Donors' OR (kind='Incomplete' AND d.id IS NULL) OR (kind='Eligible' AND d.is_available AND coalesce(d.cooldown_ends_at<=now(),true))
 OR (kind='Blood group' AND d.blood_group=values_in->>'filter') OR (kind='Area' AND length(trim(values_in->>'filter'))>=2 AND
 strpos(lower(concat_ws(' ',d.address_text,r.district,r.thana)),lower(trim(values_in->>'filter')))>0))));
 GET DIAGNOSTICS n=ROW_COUNT;
 UPDATE internal.campaigns SET recipients=n WHERE id=target_id;
 ELSIF task='settings' THEN
 SELECT jsonb_object_agg(key,trim(value)) INTO cfg FROM jsonb_each_text(values_in)
 WHERE key IN ('brand','logo','contact','helpline','privacy','terms','maintenance','registration','radius','backup','restore','reply','maximum');
 IF coalesce(cfg->>'maximum','10') NOT IN ('3','5','10') THEN RETURN 'invalid'; END IF;
 IF cfg IS NULL OR coalesce(cfg->>'radius','5') NOT IN ('3','5','10') OR length(cfg->>'brand')>60 OR
 coalesce(cfg->>'logo','Pulse') NOT IN ('Pulse','Heart','Drop') THEN RETURN 'invalid'; END IF;
 UPDATE internal.preferences SET config=config||cfg WHERE sandbox=s;
 ELSE RETURN 'invalid'; END IF;
 INSERT INTO internal.ops_events(actor,sandbox,event,target) VALUES(auth.uid(),s,task||CASE WHEN task IN ('cancel','ticket','role','announce') THEN ' '||kind ELSE '' END,target_id);
 RETURN 'saved';
END $$;
CREATE FUNCTION public.site_preferences() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT config-'backup'-'restore' FROM internal.preferences WHERE NOT sandbox
$$;
-- Store only non-default caps. Existing requests retain their original schedule.
CREATE TABLE internal.request_cap (
 request_id uuid PRIMARY KEY REFERENCES public.blood_requests(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
 km integer NOT NULL CHECK(km IN (3,5))
);
REVOKE ALL ON internal.request_cap FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION internal.limit_expansion() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cap integer;
BEGIN
 IF TG_OP='INSERT' THEN
   SELECT (config->>'maximum')::integer INTO cap FROM internal.preferences WHERE sandbox=NEW.is_test;
   IF cap IN (3,5) THEN INSERT INTO internal.request_cap VALUES(NEW.id,cap) ON CONFLICT DO NOTHING; END IF;
 ELSIF NEW.next_escalation_at IS NOT NULL THEN
   SELECT km INTO cap FROM internal.request_cap WHERE request_id=NEW.id;
 END IF;
 IF NEW.current_radius_km>=cap THEN NEW.next_escalation_at:=NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.limit_expansion() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_limit_expansion BEFORE INSERT OR UPDATE ON public.blood_requests FOR EACH ROW EXECUTE FUNCTION internal.limit_expansion();

CREATE FUNCTION internal.registration_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM internal.preferences WHERE NOT sandbox AND (config->>'maintenance'='On' OR config->>'registration'='Closed')) THEN
   RAISE EXCEPTION 'Registration paused';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.registration_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_new_signup BEFORE INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION internal.registration_guard();

CREATE FUNCTION public.member_center(task text DEFAULT 'read',kind text DEFAULT '',body_text text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); s boolean;
BEGIN
 SELECT is_test INTO s FROM public.profiles WHERE id=actor AND role IN ('donor','requester') AND is_active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Member required'; END IF;
 IF task='ticket' AND kind IN ('Support','Complaint','Donor report','Requester report','Feedback','Donation dispute','Deletion request') AND length(trim(body_text)) BETWEEN 5 AND 800 THEN
 IF (SELECT count(*) FROM internal.helpdesk WHERE owner_id=actor AND created_at>now()-interval '1 hour')>=5 THEN RAISE EXCEPTION 'Ticket limit'; END IF;
 INSERT INTO internal.helpdesk(owner_id,category,body) VALUES(actor,kind,trim(body_text));
 ELSIF task='region' AND length(kind)<=60 AND length(body_text)<=60 THEN
 INSERT INTO internal.regions VALUES(actor,nullif(trim(kind),''),nullif(trim(body_text),''))
 ON CONFLICT(profile) DO UPDATE SET district=excluded.district,thana=excluded.thana;
 ELSIF task IS DISTINCT FROM 'read' THEN RAISE EXCEPTION 'Invalid submission'; END IF;
 RETURN jsonb_build_object('tickets',(SELECT jsonb_agg(t) FROM (SELECT category,body,state,reply FROM internal.helpdesk WHERE owner_id=actor ORDER BY created_at DESC LIMIT 30)t),
 'region',(SELECT jsonb_build_object('district',district,'thana',thana) FROM internal.regions WHERE profile=actor),
 'messages',(SELECT jsonb_agg(m) FROM (SELECT c.message,c.created_at FROM internal.deliveries d JOIN internal.campaigns c ON c.id=d.campaign
 WHERE d.recipient=actor AND c.sandbox=s ORDER BY c.created_at DESC LIMIT 20)m));
END $$;
REVOKE ALL ON FUNCTION public.admin_action(uuid,text,text),public.admin_overview(integer,text),public.admin_donors(integer),public.admin_incomplete_donors(integer),
 public.ops_status(),public.ops_report(text,text,integer,text,text,text,text),public.ops_change(text,uuid,jsonb),public.member_center(text,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_action(uuid,text,text),public.admin_overview(integer,text),public.admin_donors(integer),public.admin_incomplete_donors(integer),
 public.ops_status(),public.ops_report(text,text,integer,text,text,text,text),public.ops_change(text,uuid,jsonb),public.member_center(text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.site_preferences() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_preferences() TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

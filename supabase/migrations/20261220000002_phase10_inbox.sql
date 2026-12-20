BEGIN;
SET LOCAL lock_timeout='4s';

-- Search alerts already have a unique key per recipient/request/stage.
-- Multiple volunteers can act at the same stage, so key these events by source.
CREATE TABLE internal.inbox_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 request_id uuid NOT NULL REFERENCES public.blood_requests(id) ON DELETE CASCADE,
 kind text NOT NULL,
 source_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 is_read boolean NOT NULL DEFAULT false,
 UNIQUE(user_id,request_id,kind,source_key)
);
REVOKE ALL ON internal.inbox_events FROM PUBLIC,anon,authenticated;
CREATE INDEX inbox_owner_time ON internal.inbox_events(user_id,created_at DESC);

CREATE FUNCTION internal.route_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 rid uuid;
 recipient uuid;
 event_kind text;
 source text;
BEGIN
 IF TG_TABLE_NAME='phase8_events' THEN
   rid:=NEW.request_id;
   source:=NEW.donor_id::text;
   SELECT requester_id,CASE WHEN NEW.event='accepted' AND status='locked' THEN 'filled'
     WHEN NEW.event='accepted' THEN 'accepted' ELSE 'withdrawn' END
   INTO recipient,event_kind FROM public.blood_requests WHERE id=rid;
 ELSIF TG_TABLE_NAME='donation_reports' THEN
   source:=NEW.response_id::text;
   SELECT b.id,CASE WHEN NEW.confirmed_at IS NULL THEN b.requester_id ELSE d.profile_id END
     INTO rid,recipient FROM public.donor_responses a JOIN public.blood_requests b ON b.id=a.request_id
     JOIN public.donors d ON d.id=a.donor_id WHERE a.id=NEW.response_id;
   event_kind:=CASE WHEN NEW.confirmed_at IS NULL THEN 'reported' ELSE 'confirmed' END;
 ELSE
   rid:=NEW.id;
   recipient:=NEW.requester_id;
   IF NEW.status IN ('completed','expired','cancelled') THEN
     event_kind:=NEW.status;
   ELSIF NEW.current_stage>OLD.current_stage AND NEW.status='open' THEN
     event_kind:='expanded_'||NEW.current_stage;
   ELSE RETURN NEW;
   END IF;
   source:=rid::text;
 END IF;
 INSERT INTO internal.inbox_events(user_id,request_id,kind,source_key)
 SELECT p.id,b.id,event_kind,source FROM public.profiles p JOIN public.blood_requests b ON b.id=rid
 WHERE p.id=recipient AND p.is_active AND p.is_test=b.is_test
 ON CONFLICT(user_id,request_id,kind,source_key) DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION internal.route_notice() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER notify_commitment AFTER INSERT ON internal.phase8_events
 FOR EACH ROW WHEN (NEW.event IN ('accepted','withdrawn')) EXECUTE FUNCTION internal.route_notice();
CREATE TRIGGER notify_donation AFTER INSERT OR UPDATE OF confirmed_at ON internal.donation_reports
 FOR EACH ROW EXECUTE FUNCTION internal.route_notice();
CREATE TRIGGER notify_request AFTER UPDATE OF status,current_stage ON public.blood_requests
 FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.current_stage IS DISTINCT FROM NEW.current_stage)
 EXECUTE FUNCTION internal.route_notice();

-- Never return free-form messages, links, contact details or actor identities.
CREATE FUNCTION public.my_inbox()
RETURNS TABLE(id uuid,request_id uuid,kind text,created_at timestamptz,is_read boolean,unread bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH feed AS (
   SELECT e.id,e.request_id,e.kind,e.created_at,e.is_read,e.user_id
   FROM internal.inbox_events e WHERE e.user_id=auth.uid()
   UNION ALL
   SELECT n.id,n.request_id,CASE WHEN n.type='system' AND b.status='cancelled' THEN 'cancelled'
     WHEN n.type='request_expired' THEN 'expired'
     WHEN n.type IN ('emergency_alert','stage_expansion') AND
       (b.status<>'open' OR b.deadline<=statement_timestamp()) THEN 'closed_alert'
     ELSE n.type END,n.created_at,n.is_read,n.user_id
   FROM public.notifications n LEFT JOIN public.blood_requests b ON b.id=n.request_id
   WHERE n.user_id=auth.uid()
 )
 SELECT f.id,f.request_id,f.kind,f.created_at,f.is_read,count(*) FILTER(WHERE NOT f.is_read) OVER()
 FROM feed f JOIN public.profiles p ON p.id=f.user_id AND p.is_active
 LEFT JOIN public.blood_requests b ON b.id=f.request_id
 WHERE f.request_id IS NULL OR b.is_test=p.is_test
 ORDER BY f.is_read,f.created_at DESC,f.id DESC LIMIT 30
$$;

CREATE FUNCTION public.read_inbox(p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); old_count integer; new_count integer;
BEGIN
 IF cardinality(p_ids) NOT BETWEEN 1 AND 30 OR NOT EXISTS(
   SELECT FROM public.profiles WHERE id=actor AND is_active
 ) THEN RETURN 0; END IF;
 UPDATE public.notifications SET is_read=true WHERE user_id=actor AND NOT is_read AND id=ANY(p_ids);
 GET DIAGNOSTICS old_count=ROW_COUNT;
 UPDATE internal.inbox_events SET is_read=true WHERE user_id=actor AND NOT is_read AND id=ANY(p_ids);
 GET DIAGNOSTICS new_count=ROW_COUNT;
 RETURN old_count+new_count;
END $$;
REVOKE ALL ON FUNCTION public.my_inbox(),public.read_inbox(uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_inbox(),public.read_inbox(uuid[]) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

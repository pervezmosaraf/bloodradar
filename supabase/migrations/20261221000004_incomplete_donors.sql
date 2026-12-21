BEGIN;
CREATE FUNCTION public.admin_incomplete_donors(p_page integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sandbox boolean; report jsonb;
BEGIN
 SELECT is_test INTO sandbox FROM public.profiles
 WHERE id=auth.uid() AND is_active AND role='admin';
 IF sandbox IS NULL THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
 IF p_page IS NULL OR p_page NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'Invalid page'; END IF;
 WITH pending AS MATERIALIZED (
   SELECT p.id,p.full_name AS name,p.phone,p.created_at
   FROM public.profiles p
   WHERE p.role='donor' AND p.is_test=sandbox
   AND NOT EXISTS (SELECT FROM public.donors d WHERE d.profile_id=p.id)
 ), entries AS (
   SELECT * FROM pending ORDER BY created_at DESC,id LIMIT 15 OFFSET p_page*15
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM pending),
   'entries',coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.created_at DESC,e.id),'[]'::jsonb))
 INTO report FROM entries e;
 RETURN report;
END $$;
REVOKE ALL ON FUNCTION public.admin_incomplete_donors(integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_incomplete_donors(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

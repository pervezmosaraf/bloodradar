BEGIN;
CREATE FUNCTION public.admin_donors(p_page integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sandbox boolean; report jsonb;
BEGIN
 SELECT is_test INTO sandbox FROM public.profiles WHERE id=auth.uid() AND is_active AND role='admin';
 IF sandbox IS NULL THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
 IF p_page IS NULL OR p_page NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'Invalid page'; END IF;
 WITH roster AS MATERIALIZED (
   SELECT d.id,p.full_name AS name,p.phone,d.blood_group,d.created_at,
     coalesce(nullif(lower(trim(d.address_text)),''),'Unspecified') AS area,
     (p.is_active AND d.is_available AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at<=now())) AS available,
     c.donor_id IS NOT NULL AS sharing
   FROM public.donors d JOIN public.profiles p ON p.id=d.profile_id
   LEFT JOIN internal.directory_consent c ON c.donor_id=d.id
   WHERE NOT d.is_demo AND d.is_test=sandbox AND p.is_test=sandbox AND p.role='donor'
 ), districts AS (
   SELECT area,count(*) AS n FROM roster GROUP BY area
 ), entries AS (
   SELECT * FROM roster ORDER BY created_at DESC,id LIMIT 15 OFFSET p_page*15
 )
 SELECT jsonb_build_object('total',count(*),
   'today',count(*) FILTER(WHERE (created_at AT TIME ZONE 'Asia/Dhaka')::date=(now() AT TIME ZONE 'Asia/Dhaka')::date),
   'available',count(*) FILTER(WHERE available),
   'areas',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY n DESC,area) FROM districts a),'[]'::jsonb),
   'entries',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY created_at DESC,id) FROM entries e),'[]'::jsonb))
 INTO report FROM roster;
 RETURN report;
END $$;
REVOKE ALL ON FUNCTION public.admin_donors(integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_donors(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

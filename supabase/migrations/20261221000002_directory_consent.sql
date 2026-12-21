BEGIN;
SET LOCAL lock_timeout='4s';

CREATE TABLE internal.directory_consent (
 donor_id uuid PRIMARY KEY REFERENCES public.donors(id) ON DELETE CASCADE,
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON internal.directory_consent FROM PUBLIC,anon,authenticated,service_role;

-- With no argument this reads the signed-in donor's current preference.
CREATE FUNCTION public.my_directory_sharing(p_share boolean DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own_id uuid;
BEGIN
 SELECT d.id INTO STRICT own_id FROM public.donors d
 JOIN public.profiles p ON p.id=d.profile_id AND p.is_test=d.is_test
 WHERE p.id=auth.uid() AND p.role='donor' AND p.is_active AND NOT d.is_demo;
 IF p_share IS TRUE THEN
   INSERT INTO internal.directory_consent(donor_id) VALUES(own_id) ON CONFLICT DO NOTHING;
 ELSIF p_share IS FALSE THEN
   DELETE FROM internal.directory_consent WHERE donor_id=own_id;
 END IF;
 RETURN EXISTS(SELECT FROM internal.directory_consent WHERE donor_id=own_id);
END $$;
REVOKE ALL ON FUNCTION public.my_directory_sharing(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_directory_sharing(boolean) TO authenticated;

-- Preserve the existing IP quota verbatim while extending the result type.
DO $migration$
DECLARE wrapper text;
BEGIN
 SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT wrapper
 FROM pg_proc WHERE oid='public.search_donors(double precision,double precision,integer,text)'::regprocedure
 AND md5(replace(prosrc,chr(13),''))='46ecd934ed842fffebe9ea878e97ebdf';
 IF NOT EXISTS(SELECT FROM pg_proc WHERE oid='internal.search_donors(double precision,double precision,integer,text)'::regprocedure
 AND md5(replace(prosrc,chr(13),''))='8f137361084b9890009a9663c28f7dea') THEN
   RAISE EXCEPTION 'Unexpected directory implementation';
 END IF;
 DROP FUNCTION public.search_donors(double precision,double precision,integer,text);
 DROP FUNCTION internal.search_donors(double precision,double precision,integer,text);
 EXECUTE replace(wrapper,'is_demo boolean)','is_demo boolean, contact_name text, contact_phone text)');
END $migration$;

CREATE FUNCTION internal.search_donors(p_lat double precision,p_lng double precision,
 p_radius_km integer DEFAULT 5,p_blood_group text DEFAULT NULL)
RETURNS TABLE(id uuid,label text,blood_group text,is_available boolean,distance_km numeric,
 is_demo boolean,contact_name text,contact_phone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,extensions,pg_temp AS $$
DECLARE point extensions.geography; sandbox boolean;
BEGIN
 IF p_radius_km IS NULL OR p_radius_km NOT IN (3,5,10) OR p_lat IS NULL OR p_lng IS NULL
    OR p_lat NOT BETWEEN 20 AND 27 OR p_lng NOT BETWEEN 88 AND 93 THEN
   RAISE EXCEPTION 'Invalid directory search area';
 END IF;
 SELECT p.is_test INTO sandbox FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active;
 point:=extensions.ST_SetSRID(extensions.ST_MakePoint(p_lng,p_lat),4326)::extensions.geography;
 RETURN QUERY
 WITH matches AS (
   SELECT d.blood_group::text AS grp,d.is_demo AS demo,
     greatest(0.5,round((extensions.ST_Distance(d.location,point)/500)::numeric)*0.5) AS km,
     floor(extensions.ST_Distance(d.location,point)/500) AS band,
     extensions.gen_random_uuid() AS jitter,
     CASE WHEN c.donor_id IS NOT NULL THEN p.full_name::text END AS shared_name,
     CASE WHEN c.donor_id IS NOT NULL THEN p.phone::text END AS shared_phone
   FROM public.donors d LEFT JOIN public.profiles p ON p.id=d.profile_id
   LEFT JOIN internal.directory_consent c ON c.donor_id=d.id AND NOT d.is_demo
      AND sandbox IS NOT NULL AND p.id IS NOT NULL
   WHERE d.is_available AND d.is_test=coalesce(sandbox,false)
     AND (d.profile_id IS NULL OR (p.is_active AND p.role='donor' AND p.is_test=d.is_test))
     AND (d.cooldown_ends_at IS NULL OR d.cooldown_ends_at<=now())
     AND (p_blood_group IS NULL OR p_blood_group='All' OR d.blood_group=p_blood_group)
     AND extensions.ST_DWithin(d.location,point,p_radius_km*1000)
   ORDER BY band,jitter LIMIT 50
 )
 SELECT m.jitter,(CASE WHEN m.demo THEN 'Demo Donor #' ELSE 'Registered Donor #' END
   || lpad(row_number() OVER (ORDER BY m.band,m.jitter)::text,2,'0')),
   m.grp,true,m.km,m.demo,m.shared_name,m.shared_phone FROM matches m;
END $$;
REVOKE ALL ON FUNCTION internal.search_donors(double precision,double precision,integer,text)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.search_donors(double precision,double precision,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_donors(double precision,double precision,integer,text) TO anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;

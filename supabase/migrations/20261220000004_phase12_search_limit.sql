BEGIN;
SET LOCAL lock_timeout='4s';

-- Keep the existing privacy-filtered projection behind a POST-only entry point.
ALTER FUNCTION public.search_donors(double precision,double precision,integer,text) SET SCHEMA internal;
REVOKE ALL ON FUNCTION internal.search_donors(double precision,double precision,integer,text)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE internal.search_secret (
 singleton boolean PRIMARY KEY CHECK(singleton),
 salt bytea NOT NULL
);
INSERT INTO internal.search_secret VALUES(true,extensions.gen_random_bytes(32));
CREATE TABLE internal.search_windows (
 bucket bytea PRIMARY KEY,
 hits timestamptz[] NOT NULL DEFAULT '{}',
 touched timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX search_window_age ON internal.search_windows(touched);
REVOKE ALL ON internal.search_windows,internal.search_secret FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.search_donors(
 p_lat double precision,p_lng double precision,p_radius_km integer DEFAULT 5,p_blood_group text DEFAULT NULL
) RETURNS TABLE(id uuid,label text,blood_group text,is_available boolean,distance_km numeric,is_demo boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 client inet;
 token bytea;
 recent timestamptz[];
 stamp timestamptz;
BEGIN
 -- Supabase Data API supplies the client address first in the forwarded chain.
 BEGIN
   client:=btrim(split_part(nullif(current_setting('request.headers',true),'')::json->>'x-forwarded-for',',',1))::inet;
 EXCEPTION WHEN invalid_text_representation THEN client:=NULL;
 END;
 IF client IS NULL THEN RAISE SQLSTATE 'PT400' USING MESSAGE='Client address required'; END IF;
 IF client <<= inet '::ffff:0:0/96' THEN
   client:=inet '0.0.0.0'+(client-inet '::ffff:0:0');
 END IF;
 SELECT extensions.hmac(convert_to(host(client),'UTF8'),salt,'sha256') INTO STRICT token FROM internal.search_secret;
 -- Bounded cleanup uses no new cron job. Never delete active windows.
 DELETE FROM internal.search_windows WHERE bucket IN (
   SELECT bucket FROM internal.search_windows WHERE touched<clock_timestamp()-interval '2 minutes'
   ORDER BY touched LIMIT 8 FOR UPDATE SKIP LOCKED
 );
 INSERT INTO internal.search_windows(bucket) VALUES(token) ON CONFLICT DO NOTHING;
 SELECT hits INTO STRICT recent FROM internal.search_windows WHERE bucket=token FOR UPDATE;
 stamp:=clock_timestamp();
 recent:=ARRAY(SELECT h FROM unnest(recent) h WHERE h>stamp-interval '60 seconds' ORDER BY h);
 IF cardinality(recent)>=30 THEN
   RAISE SQLSTATE 'PT429' USING MESSAGE='Search limit reached. Retry in one minute.';
 END IF;
 UPDATE internal.search_windows SET hits=array_append(recent,stamp),touched=stamp WHERE bucket=token;
 RETURN QUERY SELECT * FROM internal.search_donors(p_lat,p_lng,p_radius_km,p_blood_group);
END $$;
REVOKE ALL ON FUNCTION public.search_donors(double precision,double precision,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_donors(double precision,double precision,integer,text) TO anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;

DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR current_setting('data_directory') !~ '^/tmp/bloodradar-retry[.][[:alnum:]]{8}/db$'
  OR EXISTS(SELECT FROM public.profiles) THEN RAISE EXCEPTION 'Isolated local database only'; END IF;
END $$;
INSERT INTO auth.users(id,email,raw_user_meta_data)
 SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'fixture'||i||'@example.com',
 jsonb_build_object('full_name','Fixture '||i,'phone','017'||lpad(i::text,8,'0'),'role',CASE WHEN i<=2 THEN 'requester' ELSE 'donor' END)
 FROM generate_series(1,10) i;
INSERT INTO public.donors(profile_id,blood_group,location,address_text)
 SELECT id,'B+','SRID=4326;POINT(90.41 23.73)'::extensions.geography,'Synthetic area' FROM public.profiles WHERE role='donor';

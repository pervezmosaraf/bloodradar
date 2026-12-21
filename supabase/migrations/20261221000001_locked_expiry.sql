BEGIN;
SET LOCAL lock_timeout='4s';

-- Keep the existing worker's ACL, retry allocation and expansion logic intact.
DO $migration$
DECLARE
  worker text;
  guard text;
BEGIN
  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT worker
  FROM pg_proc WHERE oid='public.process_emergency_cascades(integer)'::regprocedure
    AND md5(replace(prosrc,chr(13),''))='f45eb1a2eac53c5da6ebe25b034944ad';
  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT guard
  FROM pg_proc WHERE oid='public.protect_blood_request_lifecycle()'::regprocedure
    AND md5(replace(prosrc,chr(13),''))='9c658165094b72bb173c71bcdbdb4c28';

  -- Only the expiry pool, its post-lock recheck and failure backoff include locked rows.
  worker := replace(worker, $old$WHERE br.status = 'open'
        AND br.deadline <= v_sweep_now$old$, $new$WHERE br.status IN ('open','locked')
        AND br.deadline <= v_sweep_now$new$);
  worker := replace(worker, $old$v_req.status <> 'open' OR v_req.deadline > v_now$old$,
    $new$v_req.status NOT IN ('open','locked') OR v_req.deadline > v_now$new$);
  worker := replace(worker, $old$WHERE id = v_candidate.id AND status = 'open';$old$,
    $new$WHERE id = v_candidate.id AND status IN ('open','locked');$new$);
  guard := replace(guard, $old$ELSIF OLD.status='locked' AND v_in_cancel_ctx AND$old$,
    $new$ELSIF OLD.status='locked' AND NEW.status='expired' AND v_in_cascade_ctx
        AND OLD.deadline<=v_now THEN NULL;
      ELSIF OLD.status='locked' AND v_in_cancel_ctx AND$new$);
  EXECUTE guard;
  EXECUTE worker;
END $migration$;
COMMIT;

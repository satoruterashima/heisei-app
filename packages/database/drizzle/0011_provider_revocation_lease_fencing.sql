-- WEB-004-B-R2: lease ownership (fencing) for the provider revocation ledger.
-- Follows 0010; 0010 is not edited. Idempotent (safe to apply twice).
--
-- Problem in 0010: complete/fail were addressed by (issuer, subject) only, so a worker whose lease
-- had run out could still close or reschedule the row after another worker (or a newer request)
-- took it over. Now every lease has its own attempt_id (a fencing token). complete/fail must present
-- the token, the token must be the current one, and for complete the lease must still be live.
-- A new request with a newer boundary invalidates the token of any worker in flight.
--
-- Rollback (manual, before any code that uses the new signatures is deployed):
--   DROP the four functions below, re-apply the four function definitions of 0010
--   (heisei_request/claim/complete/fail_provider_revocation(s)), then
--   ALTER TABLE provider_revocations DROP COLUMN attempt_id;

ALTER TABLE provider_revocations ADD COLUMN IF NOT EXISTS attempt_id uuid;

-- The old signatures cannot be kept: a caller that does not present a token must not work any more.
DROP FUNCTION IF EXISTS heisei_request_provider_revocation(uuid, timestamptz);
DROP FUNCTION IF EXISTS heisei_claim_provider_revocations(integer);
DROP FUNCTION IF EXISTS heisei_complete_provider_revocation(text, text, timestamptz);
DROP FUNCTION IF EXISTS heisei_fail_provider_revocation(text, text);

-- Records the request for every identity of the account. A newer boundary replaces an older one
-- (never lowers it) and invalidates the lease and token of a worker already in flight.
-- p_take_lease = true: the caller will carry the work out itself (the BFF with administrator
-- access); it gets a token for rows nobody else holds. attempt_id is NULL for a row somebody else
-- holds, or when p_take_lease is false (the API only records; a worker finishes it).
CREATE OR REPLACE FUNCTION heisei_request_provider_revocation(p_user_id uuid, p_boundary timestamptz, p_take_lease boolean)
RETURNS TABLE (issuer text, subject text, requested_boundary timestamptz, attempt_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_token uuid := gen_random_uuid();
BEGIN
  IF p_user_id IS NULL OR p_boundary IS NULL OR p_take_lease IS NULL OR p_boundary > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH written AS (
    INSERT INTO provider_revocations AS r (issuer, subject, user_id, requested_boundary, attempt_id, lease_until)
    SELECT i.issuer, i.subject, i.user_id, p_boundary,
           CASE WHEN p_take_lease THEN v_token END,
           CASE WHEN p_take_lease THEN now() + interval '60 seconds' END
    FROM auth_identities i WHERE i.user_id = p_user_id
    ON CONFLICT (issuer, subject) DO UPDATE SET
      requested_boundary = greatest(r.requested_boundary, excluded.requested_boundary),
      attempts = CASE WHEN excluded.requested_boundary > r.requested_boundary THEN 0 ELSE r.attempts END,
      next_attempt_at = CASE WHEN excluded.requested_boundary > r.requested_boundary THEN now() ELSE r.next_attempt_at END,
      attempt_id = CASE
        WHEN p_take_lease AND (excluded.requested_boundary > r.requested_boundary OR r.lease_until IS NULL OR r.lease_until <= now()) THEN v_token
        WHEN excluded.requested_boundary > r.requested_boundary THEN NULL
        ELSE r.attempt_id END,
      lease_until = CASE
        WHEN p_take_lease AND (excluded.requested_boundary > r.requested_boundary OR r.lease_until IS NULL OR r.lease_until <= now()) THEN now() + interval '60 seconds'
        WHEN excluded.requested_boundary > r.requested_boundary THEN NULL
        ELSE r.lease_until END,
      updated_at = now()
    RETURNING r.issuer AS w_issuer, r.subject AS w_subject, r.requested_boundary AS w_boundary, r.attempt_id AS w_attempt
  )
  SELECT w.w_issuer::text, w.w_subject::text, w.w_boundary,
         CASE WHEN w.w_attempt = v_token THEN v_token END
  FROM written w;
END $$;

-- Takes pending work for a worker with a fresh lease and a fresh token. An abandoned lease expires
-- and the row is offered again under a new token, which locks the old holder out.
CREATE OR REPLACE FUNCTION heisei_claim_provider_revocations(p_limit integer)
RETURNS TABLE (issuer text, subject text, requested_boundary timestamptz, attempt_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid_limit' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT r.issuer AS i, r.subject AS s FROM provider_revocations r
    WHERE (r.completed_boundary IS NULL OR r.completed_boundary < r.requested_boundary)
      AND r.next_attempt_at <= now() AND (r.lease_until IS NULL OR r.lease_until <= now())
    ORDER BY r.next_attempt_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE provider_revocations r SET lease_until = now() + interval '60 seconds', attempts = r.attempts + 1,
           attempt_id = gen_random_uuid(), last_attempt_at = now(), updated_at = now()
    FROM picked WHERE r.issuer = picked.i AND r.subject = picked.s
    RETURNING r.issuer AS t_issuer, r.subject AS t_subject, r.requested_boundary AS t_boundary, r.attempt_id AS t_attempt
  )
  SELECT t.t_issuer::text, t.t_subject::text, t.t_boundary, t.t_attempt FROM taken t;
END $$;

-- Closes the work up to the boundary the holder processed. Only the current token holder, while its
-- lease is live, can do it; anyone else gets 'lease_lost' and nothing changes. The boundary is clamped
-- to what was requested, and completing an older boundary leaves a newer request pending.
-- True when nothing is pending any more.
CREATE OR REPLACE FUNCTION heisei_complete_provider_revocation(p_issuer text, p_subject text, p_boundary timestamptz, p_attempt_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  settled boolean;
BEGIN
  IF p_issuer IS NULL OR p_subject IS NULL OR p_boundary IS NULL OR p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE provider_revocations r SET
    completed_boundary = greatest(coalesce(r.completed_boundary, least(p_boundary, r.requested_boundary)), least(p_boundary, r.requested_boundary)),
    lease_until = NULL, attempt_id = NULL, updated_at = now(),
    attempts = CASE WHEN least(p_boundary, r.requested_boundary) >= r.requested_boundary THEN 0 ELSE r.attempts END
  WHERE r.issuer = p_issuer AND r.subject = p_subject AND r.attempt_id = p_attempt_id AND r.lease_until > now()
  RETURNING r.completed_boundary >= r.requested_boundary INTO settled;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lease_lost';
  END IF;
  RETURN settled;
END $$;

-- A failed attempt waits (10 s, 20 s, ... at most one hour). Only the current token holder can
-- release the lease and set the schedule; a stale failure changes nothing ('lease_lost').
CREATE OR REPLACE FUNCTION heisei_fail_provider_revocation(p_issuer text, p_subject text, p_attempt_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_issuer IS NULL OR p_subject IS NULL OR p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE provider_revocations r SET lease_until = NULL, attempt_id = NULL, updated_at = now(),
    next_attempt_at = now() + least(interval '1 hour', interval '10 seconds' * power(2, least(greatest(r.attempts, 1), 10) - 1))
  WHERE r.issuer = p_issuer AND r.subject = p_subject AND r.attempt_id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lease_lost';
  END IF;
END $$;

REVOKE ALL ON FUNCTION heisei_request_provider_revocation(uuid, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_claim_provider_revocations(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_complete_provider_revocation(text, text, timestamptz, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_fail_provider_revocation(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION heisei_request_provider_revocation(uuid, timestamptz, boolean) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_claim_provider_revocations(integer) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_complete_provider_revocation(text, text, timestamptz, uuid) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_fail_provider_revocation(text, text, uuid) TO heisei_account_admin;
